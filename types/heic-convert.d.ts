declare module "heic-convert" {
  export default function convert(options: { buffer: Buffer; format: "PNG" | "JPEG"; quality?: number }): Promise<ArrayBuffer>;
}
