import type { Buffer } from 'node:buffer'
import type { OutgoingHttpHeaders, ServerResponse } from 'node:http'
import type { BrowserContextOptions, Frame, Page, chromium } from 'playwright'

export class MockFailure extends Error {
  constructor(code: string, cause?: unknown)
  code: string
}

/** A snapshot of a single document, taken after checking the mock. */
export interface MockState {
  mode: 'mock'
  id: string
  guarded: true
  ok: true
  locked: boolean
  pending: number
  requests: number
  acquired: number
  released: number
  errors: number
  moves: number
}

export interface FinalVerification {
  state: MockState
  /** Includes the main frame. */
  frames: MockState[]
  pages: number
}

/** Use the original object returned by createTestSite for a single loopback origin. */
export interface TestSite {
  html(input: string): string
  headers(
    existing?: OutgoingHttpHeaders
  ): OutgoingHttpHeaders & { 'content-security-policy': string }
  send(response: ServerResponse, input: string): void
}

export function createTestSite(): TestSite

/** A string is HTML. Document buffers must contain UTF-8 HTML. Asset buffers keep their bytes. */
type Fixture = string | { type: string; body: string | Buffer }

/** One close attempt. Elapsed time includes any bounded observation after a timeout. */
export type CloseReport = {
  resource: 'context' | 'browser'
  elapsedMs: number
  timeoutMs: number
} & (
  | { outcome: 'closed' | 'failed'; late?: never }
  | { outcome: 'timeout'; late: 'closed' | 'failed' | 'pending' }
)

export type GuardOptions = {
  mode?: 'mock'
  channel?: 'msedge' | 'chrome' | 'chromium'
  timeoutMs?: number
  closeTimeoutMs?: number
  onStage?: (name: string) => void
  onEvent?: (code: string) => void
  /** Late results are diagnostic only. A missed deadline still fails the run. */
  onClose?: (record: CloseReport) => void
} & (
  | { files: Readonly<Record<string, Fixture>>; origins?: never; site?: never }
  | { origins: readonly string[]; site?: TestSite; files?: never }
)

type ContextKey =
  | 'viewport'
  | 'deviceScaleFactor'
  | 'hasTouch'
  | 'isMobile'
  | 'locale'
  | 'screen'
  | 'colorScheme'
  | 'reducedMotion'
  | 'timezoneId'
  | 'recordVideo'
  | 'acceptDownloads'
  | 'offline'
  | 'userAgent'

/** Reject unsupported Playwright options even when passed through a variable. */
export type GuardContextOptions = Pick<BrowserContextOptions, ContextKey> &
  Partial<Record<Exclude<keyof BrowserContextOptions, ContextKey>, never>>

export interface GuardContext {
  readonly id: string
  /** Use prepare for listeners and other pre-navigation setup only. */
  open(path?: string, options?: { prepare?: (page: Page) => unknown }): Promise<Page>
  verify(page: Page): Promise<void>
  verifyFinal(page: Page): Promise<FinalVerification>
  close(): Promise<void>
}

export interface Guard {
  readonly origin: string
  readonly version: string
  newContext(settings?: GuardContextOptions): Promise<GuardContext>
  fail(): void
}

export function withGuard<T>(
  engine: typeof chromium,
  options: GuardOptions,
  run: (guard: Guard) => T
): Promise<Awaited<T>>

export function inspectMock(target: Page | Frame): Promise<MockState>
export function requireLock(target: Page | Frame, selector: string, timeout?: number): Promise<void>
export function moveRelative(target: Page | Frame, dx: number, dy: number): Promise<void>
