import type { Layer } from "effect"
import type { Binding } from "./runtime.mjs"

export interface MemoryOptions {
  vars?: Record<string, string>
  ddl?: Record<string, string>
}
export interface BindingDescription {
  name: string
  kind: "KV" | "R2" | "D1" | "Cache" | "Var"
}
export declare function memoryEnv(
  bindings: readonly BindingDescription[],
  options?: MemoryOptions,
): Record<string, unknown>
export declare function closeMemoryEnv(env: Record<string, unknown>): void
export declare function memoryLayer<B extends readonly Binding<any, any>[]>(
  bindings: B,
  options?: MemoryOptions,
): Layer.Layer<B[number] extends Binding<infer I, any> ? I : never>
