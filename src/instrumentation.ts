export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { bootNodeRuntime } = await import("./instrumentation-node");
    await bootNodeRuntime();
  }
}
