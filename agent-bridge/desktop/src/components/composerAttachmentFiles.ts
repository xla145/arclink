export type ComposerAttachment =
  | { id: string; name: string; kind: "image"; encoded: string }
  | { id: string; name: string; kind: "text"; text: string };

export const MANAGED_IMAGE_ATTACHMENTS = "managed_image_attachments_v1";
export const MAX_ATTACHMENTS_PER_KIND = 4;
const MAX_SOURCE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_ATTACHMENT_BYTES = 64 * 1024;
const MAX_MESSAGE_TEXT_BYTES = 256 * 1024;
const MAX_MESSAGE_WITH_IMAGES_BYTES = 700 * 1024;
// Keep four prepared JPEGs within the iOS per-turn image budget without
// requiring an existing preview to be re-encoded when another image is added.
const MAX_PREPARED_IMAGE_BYTES = (420 * 1024) / MAX_ATTACHMENTS_PER_KIND;
const MAX_HISTORY_IMAGE_BASE64_LENGTH = Math.ceil((256 * 1024) / 3) * 4;

export function isImageAttachment(file: File): boolean {
  return (
    file.type.startsWith("image/") ||
    /\.(avif|bmp|gif|heic|heif|ico|jpe?g|png|tiff?|webp)$/i.test(file.name)
  );
}

function fileRead(file: Blob, as: "dataURL"): Promise<string>;
function fileRead(file: Blob, as: "arrayBuffer"): Promise<ArrayBuffer>;
function fileRead(
  file: Blob,
  as: "dataURL" | "arrayBuffer",
): Promise<string | ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () =>
      reject(new Error("无法读取文件，请重新选择。"));
    reader.onload = () => {
      if (reader.result === null)
        reject(new Error("无法读取文件，请重新选择。"));
      else resolve(reader.result);
    };
    if (as === "dataURL") reader.readAsDataURL(file);
    else reader.readAsArrayBuffer(file);
  });
}

export function attachmentImageSource(encoded: string): string {
  return `data:image/jpeg;base64,${encoded}`;
}

export function historyImageSources(images: unknown): string[] {
  if (!Array.isArray(images)) return [];
  return images
    .slice(0, MAX_ATTACHMENTS_PER_KIND)
    .flatMap((value) =>
      typeof value === "string" &&
      value.length <= MAX_HISTORY_IMAGE_BASE64_LENGTH &&
      value.length % 4 === 0 &&
      /^\/9[ghij][A-Za-z0-9+/]*={0,2}$/.test(value)
        ? [attachmentImageSource(value)]
        : [],
    );
}

async function prepareImage(file: File): Promise<string> {
  if (file.size > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error("图片超过 10 MB，请选择较小的图片。");
  }
  const source = await fileRead(file, "dataURL");
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () =>
      reject(new Error("无法解码图片，请尝试常见的 JPEG 或 PNG 文件。"));
    // SVG stays in the browser's restricted image context and always leaves
    // this function as a rasterized JPEG.
    image.src = source;
  });
  const maxDimension = Math.max(image.naturalWidth, image.naturalHeight);
  if (!maxDimension || image.naturalWidth * image.naturalHeight > 64_000_000) {
    throw new Error("图片分辨率过高或无效，请缩小后重新添加。");
  }

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前窗口无法压缩图片，请重开工作区。");
  const dimensions = new Set(
    [1536, 1280, 1024, 768, 512, 384, 256].map((dimension) =>
      Math.min(dimension, maxDimension),
    ),
  );
  for (const dimension of dimensions) {
    const scale = dimension / maxDimension;
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.65, 0.5, 0.35, 0.25]) {
      const jpeg = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", quality),
      );
      if (
        jpeg?.type === "image/jpeg" &&
        jpeg.size <= MAX_PREPARED_IMAGE_BYTES
      ) {
        return (await fileRead(jpeg, "dataURL")).split(",")[1];
      }
    }
  }
  throw new Error("图片无法压缩到发送限制，请选择较小的图片。");
}

export async function prepareComposerAttachment(
  file: File,
  kind: ComposerAttachment["kind"],
): Promise<ComposerAttachment> {
  const id = crypto.randomUUID();
  const name = file.name || (kind === "image" ? "剪贴板图片" : "文本附件");
  if (kind === "image")
    return { kind, id, name, encoded: await prepareImage(file) };

  if (file.size > MAX_TEXT_ATTACHMENT_BYTES) {
    throw new Error("文本附件超过 64 KB，请拆分文件。");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      await fileRead(file, "arrayBuffer"),
    );
  } catch {
    throw new Error("无法读取 UTF-8 文本，请另存为 UTF-8 后重新添加。");
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text)) {
    throw new Error("仅支持图片和 UTF-8 文本文件。");
  }
  return { kind, id, name, text };
}

function textAttachmentBlock(
  file: Extract<ComposerAttachment, { kind: "text" }>,
): string {
  const name = file.name.replace(/[\r\n]/g, " ");
  const ticks = file.text.match(/`{3,}/g) ?? [];
  const fence = "`".repeat(
    ticks.reduce((length, run) => Math.max(length, run.length + 1), 3),
  );
  return `[附件: ${name}]\n${fence}\n${file.text}\n${fence}`;
}

export function composeAttachmentMessage(
  draft: string,
  attachments: ComposerAttachment[],
  providerId: string,
): { text: string; images: string[] } {
  const blocks = attachments.flatMap((file) =>
    file.kind === "text" ? [textAttachmentBlock(file)] : [],
  );
  const images = attachments.flatMap((file) =>
    file.kind === "image" ? [file.encoded] : [],
  );
  if (draft.trim() || blocks.length === 0) blocks.push(draft);
  const text = blocks.join("\n\n");
  const encoder = new TextEncoder();
  const content = {
    text,
    provider_id: providerId,
    ...(images.length ? { images } : {}),
  };
  if (
    encoder.encode(text).length > MAX_MESSAGE_TEXT_BYTES ||
    encoder.encode(JSON.stringify(content)).length >
      (images.length ? MAX_MESSAGE_WITH_IMAGES_BYTES : MAX_MESSAGE_TEXT_BYTES)
  ) {
    throw new Error("消息和附件过长，请减少附件或分多次发送。");
  }
  return { text, images };
}
