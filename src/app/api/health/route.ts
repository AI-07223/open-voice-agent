import { resolveChatProvider } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const provider = resolveChatProvider();
    const model = await provider.resolveModel();
    const models = await provider.listModels();
    return Response.json({
      ok: true,
      provider: provider.kind,
      baseUrl: provider.baseUrl,
      model,
      modelCount: models.length,
    });
  } catch (cause) {
    return Response.json(
      {
        ok: false,
        error: cause instanceof Error ? cause.message : "Model provider is unreachable.",
      },
      { status: 503 },
    );
  }
}
