use super::{Session, TerminalExit, TerminalSize, TerminalState, error, lock};
use agentd::Result;
use portable_pty::{Child, CommandBuilder, ExitStatus, MasterPty, PtySize, native_pty_system};
use std::{
    io::{self, Read, Write},
    os::{
        fd::{AsRawFd, RawFd},
        unix::net::UnixStream,
    },
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::Ordering,
        mpsc::{self, Receiver, SyncSender, TrySendError},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const INPUT_QUEUE: usize = 16;
const IO_BUFFER: usize = 8192;

pub(super) struct Worker {
    wake: UnixStream,
    input: SyncSender<Vec<u8>>,
    size: Arc<Mutex<TerminalSize>>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl Worker {
    pub(super) fn spawn(
        cwd: &Path,
        size: TerminalSize,
        script: Option<String>,
        state: Arc<TerminalState>,
    ) -> Result<Self> {
        let command = if let Some(script) = script {
            let mut command = CommandBuilder::new("/bin/zsh");
            command.args(["-lc", &script]);
            command
        } else {
            CommandBuilder::new_default_prog()
        };
        Self::spawn_command(cwd, size, command, state)
    }

    fn spawn_command(
        cwd: &Path,
        size: TerminalSize,
        mut command: CommandBuilder,
        state: Arc<TerminalState>,
    ) -> Result<Self> {
        let pair = native_pty_system()
            .openpty(pty_size(size))
            .map_err(|_| error("terminal_open", "无法分配本机终端。"))?;
        let fd = pair
            .master
            .as_raw_fd()
            .ok_or_else(|| error("terminal_open", "无法访问本机终端。"))?;
        configure_nonblocking(fd).map_err(|_| error("terminal_open", "无法配置本机终端。"))?;

        let (wake, wake_receiver) =
            UnixStream::pair().map_err(|_| error("terminal_open", "无法创建终端通知通道。"))?;
        wake.set_nonblocking(true)
            .and_then(|_| wake_receiver.set_nonblocking(true))
            .map_err(|_| error("terminal_open", "无法配置终端通知通道。"))?;
        let (input, inputs) = mpsc::sync_channel(INPUT_QUEUE);
        let desired_size = Arc::new(Mutex::new(size));
        let size_for_worker = desired_size.clone();
        command.cwd(cwd);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|_| error("terminal_open", "无法启动项目 Shell。"))?;
        drop(pair.slave);

        let process = Process {
            child,
            master: pair.master,
            status: None,
        };
        let thread = thread::Builder::new()
            .name("arclink-workspace-pty".into())
            .spawn(move || process.run(fd, wake_receiver, inputs, size, size_for_worker, &state))
            .map_err(|_| error("terminal_open", "无法启动终端 I/O。"))?;
        Ok(Self {
            wake,
            input,
            size: desired_size,
            thread: Mutex::new(Some(thread)),
        })
    }

    pub(super) fn wake(&self) {
        let _ = (&self.wake).write(&[1]);
    }

    pub(super) fn write(&self, bytes: Vec<u8>) -> Result<()> {
        if bytes.is_empty() {
            return Ok(());
        }
        self.input.try_send(bytes).map_err(|err| match err {
            TrySendError::Full(_) => error("terminal_busy", "终端输入队列已满，请稍后重试。"),
            TrySendError::Disconnected(_) => super::closed(),
        })?;
        self.wake();
        Ok(())
    }

    pub(super) fn resize(&self, size: TerminalSize) {
        *lock(&self.size) = size;
        self.wake();
    }
}

pub(super) fn wait_until_stopped(sessions: &[Arc<Session>]) {
    let deadline = Instant::now() + Duration::from_millis(300);
    for session in sessions {
        if let Some(handle) = lock(&session.worker.thread).take() {
            while !handle.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(5));
            }
            if handle.is_finished() {
                let _ = handle.join();
            }
        }
    }
}

fn pty_size(size: TerminalSize) -> PtySize {
    PtySize {
        rows: size.rows,
        cols: size.cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn configure_nonblocking(fd: RawFd) -> io::Result<()> {
    // The descriptor is held by the caller's PTY master.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

struct Process {
    child: Box<dyn Child + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
    status: Option<ExitStatus>,
}

impl Process {
    fn run(
        mut self,
        fd: RawFd,
        mut wake: UnixStream,
        inputs: Receiver<Vec<u8>>,
        mut size: TerminalSize,
        desired_size: Arc<Mutex<TerminalSize>>,
        state: &TerminalState,
    ) {
        let mut pending: Option<(Vec<u8>, usize)> = None;
        while !state.closing.load(Ordering::Acquire) {
            let resize_to = *lock(&desired_size);
            if size != resize_to {
                let _ = self.master.resize(pty_size(resize_to));
                size = resize_to;
            }

            if pending.is_none() {
                pending = inputs.try_recv().ok().map(|bytes| (bytes, 0));
            }
            let mut fds = [
                libc::pollfd {
                    fd,
                    events: libc::POLLIN | if pending.is_some() { libc::POLLOUT } else { 0 },
                    revents: 0,
                },
                libc::pollfd {
                    fd: wake.as_raw_fd(),
                    events: libc::POLLIN,
                    revents: 0,
                },
            ];
            // Poll both live descriptors. Periodically check child exit even if
            // a background job inherited the slave and kept it open.
            let ready = unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, 100) };
            if ready < 0 {
                if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                state.finish(io_failure());
                return;
            }
            if fds[1].revents & libc::POLLIN != 0 {
                while wake.read(&mut [0; 64]).is_ok_and(|count| count > 0) {}
                if state.closing.load(Ordering::Acquire) {
                    break;
                }
            }
            let events = fds[0].revents;
            if events & (libc::POLLIN | libc::POLLHUP | libc::POLLERR) != 0 {
                if drain_output(fd, state, 8).is_err() {
                    state.finish(io_failure());
                    return;
                }
            }
            if events & libc::POLLOUT != 0 {
                if let Some((bytes, position)) = &mut pending {
                    match write_input(fd, &bytes[*position..]) {
                        Ok(count) => {
                            *position += count;
                            if *position == bytes.len() {
                                pending = None;
                            }
                        }
                        Err(err) if retry_io(&err) => {}
                        Err(err) if err.raw_os_error() == Some(libc::EIO) => {}
                        Err(_) => {
                            state.finish(io_failure());
                            return;
                        }
                    }
                }
            }
            match self.child.try_wait() {
                Ok(Some(status)) => {
                    let _ = drain_output(fd, state, 32);
                    state.finish(TerminalExit {
                        code: status.signal().is_none().then_some(status.exit_code()),
                        signal: status.signal().map(str::to_owned),
                        error: None,
                    });
                    self.status = Some(status);
                    return;
                }
                Ok(None) => {}
                Err(_) => {
                    state.finish(io_failure());
                    return;
                }
            }
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if self.status.is_none() {
            // Until wait reaps the child, its PID cannot identify another session.
            if let Some(session) = self
                .child
                .process_id()
                .and_then(|id| i32::try_from(id).ok())
            {
                terminate_session(session, self.master.process_group_leader());
            }
            let _ = self.child.wait();
        }
    }
}

fn terminate_session(session: libc::pid_t, foreground: Option<libc::pid_t>) {
    #[cfg(target_os = "macos")]
    {
        // Enumerate process IDs as integers only. A live session check before
        // each signal restricts cleanup to jobs owned by this PTY.
        let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
        if count > 0 {
            let mut pids = vec![0; count as usize + 128];
            let size = (pids.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int;
            let actual = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), size) };
            for pid in pids.into_iter().take(actual.max(0) as usize) {
                if pid > 0 && unsafe { libc::getsid(pid) } == session {
                    unsafe { libc::kill(pid, libc::SIGKILL) };
                }
            }
        }
    }
    if let Some(group) = foreground {
        if group > 0 && unsafe { libc::getsid(group) } == session {
            unsafe { libc::kill(-group, libc::SIGKILL) };
        }
    }
    if unsafe { libc::getsid(session) } == session {
        unsafe { libc::kill(session, libc::SIGKILL) };
    }
}

fn io_failure() -> TerminalExit {
    TerminalExit {
        code: None,
        signal: None,
        error: Some("读取终端失败，您可以重新打开会话。".into()),
    }
}

fn retry_io(err: &io::Error) -> bool {
    matches!(
        err.kind(),
        io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock
    )
}

fn drain_output(fd: RawFd, state: &TerminalState, iterations: usize) -> io::Result<()> {
    let mut buffer = [0; IO_BUFFER];
    for _ in 0..iterations {
        // buffer is writable for its full length and fd belongs to Process.
        let read = unsafe { libc::read(fd, buffer.as_mut_ptr().cast(), buffer.len()) };
        if read > 0 {
            lock(&state.output).push(&buffer[..read as usize]);
            state.changed.notify_waiters();
        } else if read == 0 {
            break;
        } else {
            let err = io::Error::last_os_error();
            if retry_io(&err) || err.raw_os_error() == Some(libc::EIO) {
                break;
            }
            return Err(err);
        }
    }
    Ok(())
}

fn write_input(fd: RawFd, bytes: &[u8]) -> io::Result<usize> {
    // bytes remains alive for the duration of the call.
    let written = unsafe { libc::write(fd, bytes.as_ptr().cast(), bytes.len()) };
    if written < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(written as usize)
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    async fn read_until(state: &TerminalState, text: &str) -> String {
        let mut accumulated = Vec::new();
        let found = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            let mut cursor = 0;
            loop {
                let page = state.read(cursor).await.unwrap();
                accumulated.extend_from_slice(&page.bytes);
                let output = String::from_utf8_lossy(&accumulated);
                if output.contains(text) {
                    return output.into_owned();
                }
                assert!(page.exit.is_none(), "terminal exited early: {output}");
                cursor = page.cursor.parse().unwrap();
            }
        })
        .await;
        found.unwrap_or_else(|_| {
            panic!(
                "timed out waiting for {text:?}; received {:?}",
                String::from_utf8_lossy(&accumulated)
            )
        })
    }

    #[tokio::test]
    async fn pty_replies_to_input_and_reports_resized_grid() {
        let cwd = tempfile::tempdir().unwrap();
        let state = Arc::new(TerminalState::default());
        let worker = Worker::spawn(
            cwd.path(),
            TerminalSize { cols: 80, rows: 24 },
            Some("stty -echo; printf 'ready\n'; IFS= read -r line; pwd; stty size; printf 'input=%s\n' \"$line\"".into()),
            state.clone(),
        )
        .unwrap();
        let session = Arc::new(Session {
            owner: "test".into(),
            state,
            worker,
        });

        read_until(&session.state, "ready").await;
        session.worker.resize(TerminalSize { cols: 91, rows: 33 });
        session.worker.write(b"test-marker\r".to_vec()).unwrap();
        let output = read_until(&session.state, "input=test-marker").await;
        assert!(output.contains(cwd.path().canonicalize().unwrap().to_str().unwrap()));
        assert!(output.contains("33 91"));
        wait_until_stopped(&[session]);
    }

    #[tokio::test]
    async fn pty_interrupts_foreground_job_and_reaps_shell_on_close() {
        let cwd = tempfile::tempdir().unwrap();
        let state = Arc::new(TerminalState::default());
        let mut shell = CommandBuilder::new("/bin/sh");
        shell.args([
            "-c",
            r#"stty isig; trap 'echo interrupted' INT; printf 'shell-ready=%s\n' "$$"; while :; do IFS= read -r line; done"#,
        ]);
        let worker = Worker::spawn_command(
            cwd.path(),
            TerminalSize { cols: 80, rows: 24 },
            shell,
            state.clone(),
        )
        .unwrap();
        let session = Arc::new(Session {
            owner: "test".into(),
            state,
            worker,
        });
        let output = read_until(&session.state, "shell-ready=").await;
        let pid: libc::pid_t = output
            .lines()
            .find_map(|line| line.strip_prefix("shell-ready=")?.trim().parse().ok())
            .expect("terminal shell PID");
        session.worker.write(vec![3]).unwrap();
        read_until(&session.state, "interrupted").await;
        session.stop();
        wait_until_stopped(&[session]);
        // Signal zero only checks existence.
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
    }
}
