import type { Context, Effect, Layer } from "effect"
import type { SqlClient } from "effect/sql"

export interface KV {
  get(key: string): Effect.Effect<string | null>
  put(key: string, value: string): Effect.Effect<void>
  delete(key: string): Effect.Effect<void>
}
export interface R2 {
  get(
    key: string,
  ): Effect.Effect<{ body: ReadableStream<Uint8Array>; size: number } | null>
  put(key: string, bytes: Uint8Array): Effect.Effect<void>
  delete(key: string): Effect.Effect<void>
}
export interface Env {
  readonly value: string
}
export interface Cache {
  match(request: Request): Effect.Effect<Response | undefined>
  put(request: Request, response: Response): Effect.Effect<void>
  delete(request: Request): Effect.Effect<boolean>
}
export interface D1<
  Db extends { readonly sql: unknown; readonly tables: unknown },
> {
  readonly schema: Db
  run<A, E>(query: Effect.Effect<A, E, SqlClient.SqlClient>): Effect.Effect<A>
}

export declare function streamResponse(
  body: ReadableStream<Uint8Array>,
  headers?: HeadersInit,
): Effect.Effect<Response>
export declare function redirect(url: string): Effect.Effect<Response>
export declare function sha256(bytes: Uint8Array): Effect.Effect<string>
export declare function signMetadata(
  secret: string,
  text: string,
): Effect.Effect<string>
export declare function verifyMetadata(
  secret: string,
  text: string,
  signature: string,
): Effect.Effect<boolean>
export declare function readBytes(
  request: Request,
  limit: number,
): Effect.Effect<Uint8Array | null>
export interface Binding<Id, Shape> {
  name: string
  kind: string
  tag: Context.Key<Id, Shape>
  adapt: (raw: any) => Shape
}
export declare function fromCloudflareEnv<
  B extends readonly Binding<any, any>[],
>(
  bindings: B,
  env: Record<string, unknown>,
): Layer.Layer<B[number] extends Binding<infer I, any> ? I : never>
