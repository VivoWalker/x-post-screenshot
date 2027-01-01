self.onmessage = async ({ data }) => {
  const isEnvelope = data && typeof data === "object" && "bitmap" in data;
  const bitmap = isEnvelope ? data.bitmap : data;
  const id = isEnvelope ? data.id : undefined;
  const mimeType = isEnvelope && data.mimeType ? data.mimeType : "image/png";
  const quality = isEnvelope && Number.isFinite(data.quality) ? data.quality : undefined;
  let canvas;
  try {
    canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("bitmaprenderer").transferFromImageBitmap(bitmap);
    const options = quality !== undefined ? { type: mimeType, quality } : { type: mimeType };
    const blob = await canvas.convertToBlob(options);
    // Let the document canvas try if the worker substituted a different format.
    if (!blob.size || blob.type !== mimeType) throw new Error("编码线程未能生成所选图片格式");
    self.postMessage(isEnvelope ? { id, blob } : { blob });
  } catch (error) {
    self.postMessage(isEnvelope ? { id, error: error.message } : { error: error.message });
  } finally {
    if (canvas) canvas.width = canvas.height = 0;
    bitmap?.close?.();
  }
};
