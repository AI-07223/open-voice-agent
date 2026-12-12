import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  serverExternalPackages: ["kokoro-js", "@huggingface/transformers", "onnxruntime-node"],
};

export default nextConfig;
