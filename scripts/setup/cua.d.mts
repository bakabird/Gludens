export const DRIVER_VERSION: string
export function installDriver(
  platform: 'win32' | 'darwin',
  download?: typeof fetch,
  run?: (file: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) =>
    Promise<{ status: number | null }>,
): Promise<void>
