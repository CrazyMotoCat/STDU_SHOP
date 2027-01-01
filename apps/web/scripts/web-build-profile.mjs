import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// The single-VDS HTTPS profile serves /v1 and /v2 through the same-origin
// proxy. Never bake an internal host or credential into the browser bundle.
export function validWebBuildProfile(profile, base) {
  if (profile === 'https') return base === '/';
  if (profile !== 'loopback' || typeof base !== 'string') return false;
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(base);
  return Boolean(match && Number(match[1]) <= 65535);
}

export function validWebRuntimeProfile(
  builtProfile,
  builtBase,
  runtimeProfile,
  runtimeBase,
) {
  const effectiveProfile =
    runtimeProfile || (builtProfile === 'loopback' ? 'loopback' : '');
  return (
    validWebBuildProfile(builtProfile, builtBase) &&
    effectiveProfile === builtProfile &&
    runtimeBase === builtBase
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [mode, first, second, file] = process.argv.slice(2);
  let valid = false;
  try {
    if (mode === '--build') valid = validWebBuildProfile(first, second);
    if (
      mode === '--write-receipt' &&
      file &&
      validWebBuildProfile(first, second)
    ) {
      // The runtime copy is root-owned and read-only to the node user.
      writeFileSync(
        file,
        JSON.stringify({ profile: first, base: second }) + '\n',
        {
          flag: 'wx',
          mode: 0o444,
        },
      );
      valid = true;
    }
    if (mode === '--runtime' && first) {
      const receipt = JSON.parse(readFileSync(first, 'utf8'));
      valid = validWebRuntimeProfile(
        receipt.profile,
        receipt.base,
        process.env.COOKIE_PROFILE,
        process.env.NEXT_PUBLIC_API_BASE_URL,
      );
    }
  } catch {
    /* malformed or missing receipts fail closed without echoing values */
  }
  if (!valid) {
    console.error(
      'Invalid web API build/runtime profile. Use loopback with an exact 127.0.0.1 HTTP address, or https with the same-origin base /. Rebuild after changing the profile.',
    );
    process.exitCode = 1;
  }
}
