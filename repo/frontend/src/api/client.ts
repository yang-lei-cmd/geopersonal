import type { paths } from '../types/api'

type SuccessResponses = {
  [Path in keyof paths]: paths[Path] extends { get: { responses: infer Responses } }
    ? Responses extends { 200: { content: { 'application/json': infer Body } } }
      ? Body
      : never
    : never
}[keyof paths]

export type Envelope<T> = Pick<SuccessResponses, 'code' | 'message'> & { data: T }
export type ApiErrorPayload = Envelope<unknown>
export type ApiPath = keyof paths
type PathParameters = { item_id: number | string }
type ConcretePath<Path extends ApiPath> = Path extends `${infer Prefix}{${infer Parameter}}${infer Suffix}`
  ? `${Prefix}${PathParameters[Parameter & keyof PathParameters]}${Suffix}`
  : Path

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly payload: ApiErrorPayload | null,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export async function request<T>(
  path: ConcretePath<ApiPath> | `${ConcretePath<ApiPath>}?${string}`,
  init?: RequestInit,
): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      ...init,
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    })
  } catch {
    throw new ApiError('无法连接后端，请确认服务已启动。', 0, null)
  }

  let payload: Envelope<unknown>
  try {
    payload = (await response.json()) as Envelope<unknown>
  } catch {
    throw new ApiError('后端返回了无法解析的响应。', response.status, null)
  }
  if (!response.ok) {
    throw new ApiError(payload.message || '请求失败，请稍后重试。', response.status, payload)
  }
  return payload.data as T
}
