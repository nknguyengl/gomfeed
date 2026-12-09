/**
 * Stands in for Google's and Facebook's OAuth servers inside the test process: better-auth's
 * callback exchanges the code and reads the profile with the global `fetch`, so this replaces
 * `fetch` for the providers' hosts only and lets every other request (the test hub itself) through.
 * The profile each provider answers with is the test's to choose, per authorization code.
 */

/** What a provider says about the person who consented. Unset `email`: the provider gives none. */
export interface FakeProfile {
  id: string;
  name: string;
  email?: string;
  emailVerified?: boolean;
  picture?: string;
}

const PROVIDER_HOSTS = new Set(['oauth2.googleapis.com', 'openidconnect.googleapis.com', 'www.googleapis.com', 'graph.facebook.com']);

/** An unsigned JWT: better-auth's Google provider decodes the token endpoint's `id_token` without verifying it. */
function unsignedJwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none', typ: 'JWT' })}.${part(claims)}.`;
}

export class FakeOAuthProviders {
  /** Every provider request, `METHOD url`, to see what better-auth calls. */
  readonly requests: string[] = [];
  private readonly profiles = new Map<string, FakeProfile>();
  /** Access token → the code it was issued for. */
  private readonly tokens = new Map<string, string>();
  private realFetch: typeof fetch | null = null;

  /** The authorization code a callback can carry to sign `profile` in. */
  code(profile: FakeProfile): string {
    const code = `code-${crypto.randomUUID()}`;
    this.profiles.set(code, profile);
    return code;
  }

  install(): void {
    if (this.realFetch) return;
    const real = globalThis.fetch;
    this.realFetch = real;
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (!PROVIDER_HOSTS.has(url.hostname)) return real(input, init);
      this.requests.push(`${request.method} ${url.origin}${url.pathname}`);
      return this.answer(url, request);
    };
  }

  uninstall(): void {
    if (this.realFetch) globalThis.fetch = this.realFetch;
    this.realFetch = null;
  }

  private async answer(url: URL, request: Request): Promise<Response> {
    if (url.pathname.endsWith('/token') || url.pathname.endsWith('/oauth/access_token')) {
      const body = request.method === 'POST' ? new URLSearchParams(await request.text()) : url.searchParams;
      const code = body.get('code') ?? '';
      const profile = this.profiles.get(code);
      if (!profile) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      const accessToken = `access-${crypto.randomUUID()}`;
      this.tokens.set(accessToken, code);
      const google = url.hostname.endsWith('googleapis.com');
      return Response.json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        scope: google ? 'openid email profile' : 'email,public_profile',
        ...(google
          ? {
              id_token: unsignedJwt({
                iss: 'https://accounts.google.com',
                sub: profile.id,
                name: profile.name,
                email: profile.email,
                email_verified: profile.emailVerified ?? true,
                picture: profile.picture,
                iat: Math.floor(Date.now() / 1000),
                exp: Math.floor(Date.now() / 1000) + 3600,
              }),
            }
          : {}),
      });
    }
    if (url.hostname === 'graph.facebook.com' && url.pathname.endsWith('/debug_token')) {
      // better-auth checks the user's access token against the app before reading the profile.
      const code = this.tokens.get(url.searchParams.get('input_token') ?? '');
      const profile = code ? this.profiles.get(code) : undefined;
      return Response.json({ data: { is_valid: profile !== undefined, app_id: url.searchParams.get('access_token')?.split('|')[0], user_id: profile?.id } });
    }
    if (url.hostname === 'graph.facebook.com' && url.pathname.endsWith('/me')) {
      const token = url.searchParams.get('access_token') ?? request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
      const code = this.tokens.get(token);
      const profile = code ? this.profiles.get(code) : undefined;
      if (!profile) return Response.json({ error: { message: 'Invalid OAuth access token' } }, { status: 400 });
      return Response.json({
        id: profile.id,
        name: profile.name,
        ...(profile.email ? { email: profile.email } : {}),
        picture: { data: { url: profile.picture ?? 'https://example.test/avatar.png', is_silhouette: false } },
      });
    }
    return Response.json({ error: `fake provider has no ${url.pathname}` }, { status: 404 });
  }
}
