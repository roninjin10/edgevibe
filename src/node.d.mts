export interface FetchWorker<Env> {
  fetch(request: Request, env: Env): Promise<Response>
}
export declare function serve<Env>(
  worker: FetchWorker<Env>,
  env: Env,
  options?: { port?: number; hostname?: string },
): Promise<{ url: string; close(): Promise<void> }>
