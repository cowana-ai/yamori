import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { homeDir } from '../paths.ts';
import { type DownloadAsset, type DownloadOptions, downloadChecked } from './download.ts';

const release = 'b12867';
const archives = {
  'darwin-arm64': ['macos-arm64.tar.gz', 16968447, '86770616da1c5b9057890adb6d47f101eac06bca20303e00bb24fb23b03393c2'],
  'darwin-x64': ['macos-x64.tar.gz', 12700839, '63429a0abd5b3a119eb6b4cc79bf9ea006df277d37ebfd9d534e72acf0c917d9'],
  'linux-arm64': ['ubuntu-arm64.tar.gz', 19141493, '4b761498375b2ceecbcb3172bad15f1b2950b52dc9fe375adbd84475a3cd63cc'],
  'linux-x64': ['ubuntu-x64.tar.gz', 23601160, '2c5ceea3c69db7968b4d78f5f5e24aed497751ba79c72da5259b728cba96c0b9'],
  'win32-arm64': ['win-cpu-arm64.zip', 13445855, 'f23efc747b2655c5c627b26ac1389c4bc9d69daf9eda51718eeff3af4c12b1f0'],
  'win32-x64': ['win-cpu-x64.zip', 25420652, '50d77f0d1e0f0da66d9e33b932eb9302683ccd96a55140ed9721e8061d1d1324'],
} as const;
const run = promisify(execFile);
// The upstream Ubuntu builds need libgomp. Keep the verified library alongside
// llama-server on Debian-based systems that do not ship it (no apt or sudo).
const linuxOpenMP = {
  'linux-arm64': [
    'arm64',
    'aarch64-linux-gnu',
    104092,
    'a48b70dd1a95585466b40bd94564bce56ebcb2566e49ccdb6441e996aaab2098',
  ],
  'linux-x64': [
    'amd64',
    'x86_64-linux-gnu',
    115772,
    '48fec46bda7f5b1638b9e959889bfbc20491247d402d120bb152687eb48143d7',
  ],
} as const;

export interface RuntimeArchive extends DownloadAsset {
  directory: string;
  executable: string;
  archiveRoot: string;
  openMP?: DownloadAsset & { triplet: string };
}

export function runtimeArchive(platform = process.platform, arch = process.arch): RuntimeArchive | undefined {
  const target = `${platform}-${arch}`;
  const entry = archives[target as keyof typeof archives];
  if (!entry) return undefined;
  const [suffix, bytes, sha256] = entry;
  const openMP = linuxOpenMP[target as keyof typeof linuxOpenMP];
  return {
    label: 'llama.cpp runtime',
    url: `https://github.com/ggml-org/llama.cpp/releases/download/${release}/llama-${release}-bin-${suffix}`,
    bytes,
    sha256,
    directory: `llama-${release}-${target}`,
    executable: platform === 'win32' ? 'llama-server.exe' : 'llama-server',
    archiveRoot: platform === 'win32' ? '.' : `llama-${release}`,
    ...(openMP
      ? {
          openMP: {
            label: 'libgomp runtime library',
            url: `https://deb.debian.org/debian/pool/main/g/gcc-12/libgomp1_12.2.0-14+deb12u1_${openMP[0]}.deb`,
            triplet: openMP[1],
            bytes: openMP[2],
            sha256: openMP[3],
          },
        }
      : {}),
  };
}

export function managedLlamaServer(home = homeDir()): string | undefined {
  const archive = runtimeArchive();
  return archive ? path.join(home, 'runtime', archive.directory, archive.executable) : undefined;
}

export async function installLlamaServer(
  archive: RuntimeArchive,
  options: DownloadOptions & {
    home?: string;
    extract?: (archive: string, destination: string) => Promise<unknown>;
    verify?: (binary: string) => Promise<unknown>;
  },
): Promise<void> {
  const parent = path.join(options.home ?? homeDir(), 'runtime');
  const target = path.join(parent, archive.directory);
  const executable = path.join(target, archive.executable);
  if ((await fs.stat(executable).catch(() => undefined))?.isFile()) return;

  await fs.mkdir(parent, { recursive: true });
  const staging = await fs.mkdtemp(path.join(parent, '.llama-'));
  try {
    const file = path.join(staging, process.platform === 'win32' ? 'runtime.zip' : 'runtime.tar.gz');
    const unpacked = path.join(staging, 'unpacked');
    await fs.mkdir(unpacked);
    await downloadChecked(archive, file, options);
    const tar =
      process.platform === 'win32'
        ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
        : '/usr/bin/tar';
    const extract =
      options.extract ??
      ((source, destination) =>
        run(tar, ['-xf', source, '-C', destination], { signal: options.signal, windowsHide: true }));
    await extract(file, unpacked);

    const source = path.join(unpacked, archive.archiveRoot);
    const binary = path.join(source, archive.executable);
    if (!(await fs.stat(binary).catch(() => undefined))?.isFile())
      throw new Error('The llama.cpp runtime archive is missing llama-server.');
    const verify =
      options.verify ??
      ((file: string) =>
        run(file, ['--version'], { cwd: source, signal: options.signal, windowsHide: true, timeout: 10_000 }));
    try {
      await verify(binary);
    } catch (error) {
      const details = error as { stderr?: string };
      const openMP = archive.openMP;
      const dpkg = '/usr/bin/dpkg-deb';
      if (
        !openMP ||
        !details.stderr?.includes('libgomp.so.1') ||
        !(await fs.stat(dpkg).catch(() => undefined))?.isFile()
      )
        throw new Error(
          `Could not start the downloaded llama.cpp runtime. ${details.stderr?.trim() || (error as Error).message}`,
          { cause: error },
        );
      const deb = path.join(staging, 'libgomp.deb');
      const library = path.join(staging, 'libgomp');
      await downloadChecked(openMP, deb, {
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
      await run(dpkg, ['-x', deb, library], { cwd: staging, signal: options.signal });
      const relative = path.join('usr', 'lib', openMP.triplet, 'libgomp.so.1');
      await fs.copyFile(path.join(library, relative), path.join(source, 'libgomp.so.1'));
      await verify(binary);
    }
    options.signal?.throwIfAborted();
    try {
      await fs.rename(source, target);
    } catch (error) {
      // Another window may have finished the same verified install first.
      if (!(await fs.stat(executable).catch(() => undefined))?.isFile()) throw error;
    }
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}
