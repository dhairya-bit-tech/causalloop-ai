import crypto from "node:crypto";

export function verifyGitHubSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader || !secret) {
    return false;
  }
  const expectedPrefix = "sha256=";
  if (!signatureHeader.startsWith(expectedPrefix)) {
    return false;
  }
  const payload = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
  const computed = `${expectedPrefix}${crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("hex")}`;

  const sigBuf = Buffer.from(signatureHeader, "utf8");
  const compBuf = Buffer.from(computed, "utf8");
  if (sigBuf.length !== compBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(sigBuf, compBuf);
}

export function createGitHubSignature(rawBody: Buffer | string, secret: string): string {
  const payload = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
  return `sha256=${crypto.createHmac("sha256", secret).update(payload).digest("hex")}`;
}
