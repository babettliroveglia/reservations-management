// The public half of the Workers' signing key, at the standard OpenID Connect discovery addresses, so
// Google (Workload Identity Federation) can check the tokens src/gcal.ts signs. Public information.
import { keyId, type GcalEnv } from './gcal.ts';

const json = (data: unknown) => new Response(JSON.stringify(data), {
  headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' },
});

export async function oidc(url: URL, env: GcalEnv): Promise<Response | null> {
  if (!env.GCAL_SIGNING_KEY || !env.GCAL_ISSUER) return null;
  const issuer = env.GCAL_ISSUER.replace(/\/$/, '');
  if (url.pathname === '/.well-known/openid-configuration') {
    return json({
      issuer,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      response_types_supported: ['id_token'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
    });
  }
  if (url.pathname === '/.well-known/jwks.json') {
    const { kty, n, e } = JSON.parse(env.GCAL_SIGNING_KEY) as JsonWebKey;
    return json({ keys: [{ kty, n, e, alg: 'RS256', use: 'sig', kid: await keyId({ n, e }) }] });
  }
  return null;
}
