const ORGANIZATION_PATH = '/api/auth/organization/';

interface FetchHandler {
  handler: (request: Request) => Promise<Response>;
}

/**
 * better-auth's request handler with one status fix: some organization endpoints (e.g.
 * `remove-member`) answer a signed-in member who lacks the permission with 401, which the SPA
 * would read as "signed out". On `/api/auth/organization/*` a 401 whose code is not
 * `UNAUTHORIZED` (the no-session case) becomes 403; body and headers stay as they were.
 * Other 401s, such as a wrong password on sign-in, are left alone.
 */
export function authFetchHandler(auth: FetchHandler): FetchHandler {
  return {
    async handler(request) {
      const response = await auth.handler(request);
      if (response.status !== 401 || !new URL(request.url).pathname.startsWith(ORGANIZATION_PATH)) return response;
      const body = await response.text();
      let code: unknown;
      try {
        code = (JSON.parse(body) as { code?: unknown }).code;
      } catch {
        code = undefined;
      }
      const status = typeof code === 'string' && code !== 'UNAUTHORIZED' ? 403 : 401;
      return new Response(body, { status, statusText: status === 403 ? 'Forbidden' : response.statusText, headers: response.headers });
    },
  };
}
