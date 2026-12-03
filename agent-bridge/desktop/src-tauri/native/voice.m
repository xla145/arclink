#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <Speech/Speech.h>
#include <stdlib.h>
#include <string.h>

// All session transitions run on the AppKit main queue. The audio tap only
// writes to its own recognition request.
@interface ArcVoiceSession : NSObject
@property(nonatomic, copy) NSString *windowLabel;
@property(nonatomic, copy) NSString *token;
@property(nonatomic, copy) NSString *phase;
@property(nonatomic, copy) NSString *text;
@property(nonatomic, copy) NSString *error;
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, strong) SFSpeechRecognizer *recognizer;
@property(nonatomic, strong) SFSpeechAudioBufferRecognitionRequest *request;
@property(nonatomic, strong) SFSpeechRecognitionTask *task;
@property(nonatomic) BOOL hasTap;
@end

@implementation ArcVoiceSession
@end

static ArcVoiceSession *current;

static BOOL isFinished(ArcVoiceSession *session) {
    return [session.phase isEqualToString:@"complete"] || [session.phase isEqualToString:@"failed"];
}

static void stopAudio(ArcVoiceSession *session) {
    [session.engine stop];
    if (session.hasTap) {
        [session.engine.inputNode removeTapOnBus:0];
        session.hasTap = NO;
    }
    [session.request endAudio];
    session.engine = nil;
}

static void finish(ArcVoiceSession *session, NSString *phase, NSString *error) {
    stopAudio(session);
    [session.task cancel];
    session.task = nil;
    session.request = nil;
    session.recognizer = nil;
    session.phase = phase;
    session.error = error;
    // Keep the result for its owner even if another composer asks to record
    // between recognition finishing and the owner's next status poll.
    if (!isFinished(session)) return;
    __weak ArcVoiceSession *pending = session;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC),
                   dispatch_get_main_queue(), ^{
        if (current && current == pending) current = nil;
    });
}

static void stopRecording(ArcVoiceSession *session) {
    if (![session.phase isEqualToString:@"recording"]) return;
    session.phase = @"transcribing";
    stopAudio(session);
    [session.task finish];
    __weak ArcVoiceSession *pending = session;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC),
                   dispatch_get_main_queue(), ^{
        ArcVoiceSession *voice = pending;
        if (voice && current == voice && [voice.phase isEqualToString:@"transcribing"]) {
            finish(voice, @"failed", @"语音转写超时，请重试。");
        }
    });
}

static void beginRecording(ArcVoiceSession *session) {
    if (current != session || ![session.phase isEqualToString:@"requesting"]) return;
    NSLocale *locale = [NSLocale localeWithLocaleIdentifier:
        NSLocale.preferredLanguages.firstObject ?: NSLocale.currentLocale.localeIdentifier];
    SFSpeechRecognizer *recognizer = [[SFSpeechRecognizer alloc] initWithLocale:locale];
    if (!recognizer.isAvailable || !recognizer.supportsOnDeviceRecognition) {
        finish(session, @"failed", @"当前语种的本机语音识别不可用。");
        return;
    }

    AVAudioEngine *engine = [[AVAudioEngine alloc] init];
    AVAudioInputNode *input = engine.inputNode;
    AVAudioFormat *format = [input outputFormatForBus:0];
    if (!input || format.sampleRate <= 0 || format.channelCount == 0) {
        finish(session, @"failed", @"找不到可用的麦克风。");
        return;
    }

    SFSpeechAudioBufferRecognitionRequest *request = [[SFSpeechAudioBufferRecognitionRequest alloc] init];
    request.requiresOnDeviceRecognition = YES;
    request.shouldReportPartialResults = YES;
    session.engine = engine;
    session.recognizer = recognizer;
    session.request = request;

    @try {
        [input installTapOnBus:0 bufferSize:1024 format:format
                         block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
            (void)when;
            [request appendAudioPCMBuffer:buffer];
        }];
        session.hasTap = YES;
        [engine prepare];
        if (![engine startAndReturnError:nil]) {
            finish(session, @"failed", @"无法启动麦克风，请检查系统输入设置。");
            return;
        }
    } @catch (NSException *exception) {
        finish(session, @"failed", @"无法启动麦克风，请检查系统输入设置。");
        return;
    }

    session.phase = @"recording";
    __weak ArcVoiceSession *recording = session;
    session.task = [recognizer recognitionTaskWithRequest:request
                                            resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            ArcVoiceSession *voice = recording;
            if (!voice || current != voice ||
                (![voice.phase isEqualToString:@"recording"] &&
                 ![voice.phase isEqualToString:@"transcribing"])) return;

            if (result) voice.text = result.bestTranscription.formattedString;
            if (result.isFinal) {
                if (voice.text.length) finish(voice, @"complete", nil);
                else finish(voice, @"failed", @"没有识别到语音，请重试。");
            } else if (error) {
                finish(voice, @"failed", @"本机语音识别失败，请重试。");
            }
        });
    }];

    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC),
                   dispatch_get_main_queue(), ^{
        ArcVoiceSession *voice = recording;
        if (voice && current == voice) stopRecording(voice);
    });
}

static char *encode(NSDictionary *status) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:status options:0 error:nil];
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return strdup(json.UTF8String ?: "{}");
}

static char *status(ArcVoiceSession *session) {
    NSMutableDictionary *result = [@{@"phase": session.phase} mutableCopy];
    if ([session.phase isEqualToString:@"complete"]) result[@"text"] = session.text;
    if (session.error) result[@"error"] = session.error;
    return encode(result);
}

static ArcVoiceSession *sessionFor(const char *window, const char *token) {
    if ([current.windowLabel isEqualToString:@(window)] &&
        [current.token isEqualToString:@(token)]) return current;
    return nil;
}

char *arc_voice_start(const char *window, const char *token) {
    @autoreleasepool {
        if (current) {
            if (!isFinished(current)) {
                return encode(@{@"phase": @"failed", @"error": @"已有语音输入正在使用麦克风。"});
            }
            return encode(@{@"phase": @"failed", @"error": @"上一段语音正在交回对话，请稍后重试。"});
        }
        ArcVoiceSession *session = [[ArcVoiceSession alloc] init];
        session.windowLabel = @(window);
        session.token = @(token);
        session.phase = @"requesting";
        current = session;

        __weak ArcVoiceSession *pending = session;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 90 * NSEC_PER_SEC),
                       dispatch_get_main_queue(), ^{
            ArcVoiceSession *voice = pending;
            if (voice && current == voice && [voice.phase isEqualToString:@"requesting"]) {
                finish(voice, @"failed", @"等待系统权限超时，请重试。");
            }
        });
        [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
            dispatch_async(dispatch_get_main_queue(), ^{
                ArcVoiceSession *voice = pending;
                if (!voice || current != voice || ![voice.phase isEqualToString:@"requesting"]) return;
                if (!granted) {
                    finish(voice, @"failed", @"请在系统设置中允许 ArcLink 使用麦克风。");
                    return;
                }
                [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus authorization) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        ArcVoiceSession *authorized = pending;
                        if (!authorized || current != authorized ||
                            ![authorized.phase isEqualToString:@"requesting"]) return;
                        if (authorization == SFSpeechRecognizerAuthorizationStatusAuthorized) beginRecording(authorized);
                        else finish(authorized, @"failed", @"请在系统设置中允许 ArcLink 使用语音识别。");
                    });
                }];
            });
        }];
        return status(session);
    }
}

char *arc_voice_status(const char *window, const char *token) {
    @autoreleasepool {
        ArcVoiceSession *session = sessionFor(window, token);
        if (!session) return encode(@{@"phase": @"cancelled"});
        return status(session);
    }
}

void arc_voice_stop(const char *window, const char *token) {
    @autoreleasepool {
        ArcVoiceSession *session = sessionFor(window, token);
        if (session) stopRecording(session);
    }
}

void arc_voice_cancel(const char *window, const char *token) {
    @autoreleasepool {
        ArcVoiceSession *session = sessionFor(window, token);
        if (!session) return;
        finish(session, @"cancelled", nil);
        current = nil;
    }
}

void arc_voice_close_window(const char *window) {
    @autoreleasepool {
        if (![current.windowLabel isEqualToString:@(window)]) return;
        finish(current, @"cancelled", nil);
        current = nil;
    }
}

void arc_voice_close_all(void) {
    @autoreleasepool {
        if (!current) return;
        finish(current, @"cancelled", nil);
        current = nil;
    }
}
