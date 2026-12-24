/**
 * Import boundaries of the monorepo, enforced in CI (`pnpm boundaries`, reporter `err` so a
 * violation fails the job). `scripts/boundary-check.ts` proves every rule still fires.
 */
const HUB = '^apps/hub/src/';
/** Prefix of an installed package's real path (pnpm resolves into node_modules/.pnpm/...). */
const NPM = 'node_modules/.*';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'platform-not-modules',
      comment: 'platform is the base layer; it learns about modules only through DI tokens bound by the composition root.',
      severity: 'error',
      from: { path: `${HUB}platform/` },
      to: { path: `${HUB}modules/` },
    },
    {
      name: 'module-via-index-only',
      comment: 'A module reaches another module only through its public barrels (index.ts, or system.ts for the CLI).',
      severity: 'error',
      from: { path: `${HUB}modules/([^/]+)/` },
      to: {
        path: `${HUB}modules/[^/]+/`,
        pathNot: [`${HUB}modules/$1/`, `${HUB}modules/[^/]+/(index|system)\\.ts$`],
      },
    },
    {
      name: 'root-via-index-only',
      comment: 'Entry points and the composition root use the public barrels of modules too.',
      severity: 'error',
      from: { path: `${HUB}[^/]+\\.ts$` },
      to: { path: `${HUB}modules/[^/]+/`, pathNot: `${HUB}modules/[^/]+/(index|system)\\.ts$` },
    },
    {
      name: 'domain-is-pure',
      comment: 'domain/ holds rules without I/O: only its own files, zod and the shared contracts (no @nestjs, pg, drizzle, node: APIs).',
      severity: 'error',
      from: { path: `${HUB}modules/[^/]+/domain/` },
      to: {
        pathNot: [`${HUB}modules/[^/]+/domain/`, '^packages/contracts/', `${NPM}/zod/`],
      },
    },
    {
      name: 'agent-not-hub',
      comment: 'Agent and hub share code only through packages/*.',
      severity: 'error',
      from: { path: '^apps/agent/' },
      to: { path: '^apps/hub/' },
    },
    {
      name: 'hub-not-agent',
      comment: 'Agent and hub share code only through packages/*.',
      severity: 'error',
      from: { path: '^apps/hub/' },
      to: { path: '^apps/agent/' },
    },
    {
      name: 'agent-contracts-subpath',
      comment: 'The agent imports only @gomfeed/contracts/agent, the part the public agent repository ships.',
      severity: 'error',
      from: { path: '^apps/agent/' },
      to: { path: '^packages/contracts/src/(index\\.ts$|api/)' },
    },
    {
      name: 'agent-contracts-without-api',
      comment: 'The agent entry of the contracts never reaches src/api/, the hub API surface kept out of the public repository.',
      severity: 'error',
      from: { path: '^packages/contracts/src/agent\\.ts$' },
      to: { path: '^packages/contracts/src/api/', reachable: true },
    },
    {
      name: 'with-system-allow-list',
      comment: 'withSystem bypasses RLS: only the system admin service, its back-office reads, the signal log upkeep (pruning, alert tick) and the data-migration runner may use it.',
      severity: 'error',
      from: {
        path: '^apps/hub/src/',
        pathNot: [
          `${HUB}modules/identity/system-admin\\.ts$`,
          `${HUB}modules/identity/system-admin-reads\\.ts$`,
          `${HUB}modules/identity/system-signal-(reads|alerts)\\.ts$`,
          `${HUB}platform/db/migrate-data\\.ts$`,
        ],
      },
      to: { path: `${HUB}platform/db/with-system\\.ts$` },
    },
    {
      name: 'with-pool-allow-list',
      comment:
        'withPool opens the industry pool tables: only the pool collector, its store, the YouTube search budget, the pool classifier, the group discovery store, the free keyword tool ledger and the pre-workspace suggestion store may use it (seed and delivery read the pool through lookup functions inside the tenant frame).',
      severity: 'error',
      from: {
        path: '^apps/hub/src/',
        pathNot: [
          `${HUB}platform/nest/platform-module\\.ts$`,
          `${HUB}modules/collect/app/pool-store\\.ts$`,
          `${HUB}modules/collect/app/pool-collector\\.ts$`,
          `${HUB}modules/collect/app/youtube-search-budget\\.ts$`,
          `${HUB}modules/classify/app/pool-classifier\\.ts$`,
          `${HUB}modules/discovery/app/group-store\\.ts$`,
          `${HUB}modules/leads/app/user-suggest-store\\.ts$`,
        ],
      },
      to: { path: `${HUB}platform/db/with-pool\\.ts$` },
    },
    {
      name: 'web-only-contracts',
      comment: 'The SPA talks to the hub over HTTP; of the workspace packages it may import only the contracts and the web kit it shares with the site.',
      severity: 'error',
      from: { path: '^apps/web/' },
      to: { path: '^(apps|packages)/', pathNot: ['^apps/web/', '^packages/contracts/', '^packages/web-kit/'] },
    },
    {
      name: 'site-only-web-kit',
      comment: 'gomfeed.com is static files: of the workspace it may import only its own code and the web kit, never the app, the hub or the agent.',
      severity: 'error',
      from: { path: '^apps/site/' },
      to: { path: '^(apps|packages)/', pathNot: ['^apps/site/', '^packages/web-kit/'] },
    },
    {
      name: 'demo-only-web',
      comment: "The demo runs the web app's own screens over made-up data: of the workspace it may import the app's source and messages (never its test helpers and fixtures), the contracts and the web kit.",
      severity: 'error',
      from: { path: '^apps/demo/' },
      to: { path: '^(apps|packages)/', pathNot: ['^apps/demo/', '^apps/web/src/(?!test/)', '^apps/web/messages/', '^packages/contracts/', '^packages/web-kit/'] },
    },
    {
      name: 'demo-is-a-leaf',
      comment: 'Nothing is built on the demo; the site only copies its exported files.',
      severity: 'error',
      from: { path: '^(apps|packages)/', pathNot: '^apps/demo/' },
      to: { path: '^apps/demo/' },
    },
    {
      name: 'cli-without-nest',
      comment: 'The hub CLI runs from source without a build, so nothing it reaches may load Nest (decorators).',
      severity: 'error',
      from: { path: `${HUB}cli\\.ts$` },
      to: { path: `${NPM}/@nestjs/`, reachable: true },
    },
    {
      name: 'controller-no-db',
      comment: 'Controllers use TenantTx; pools, withTenant and the platform db layer stay in adapters.',
      severity: 'error',
      from: { path: '-controller\\.ts$' },
      to: { path: [`${HUB}platform/db/`, `${HUB}platform/nest/db-tokens\\.ts$`] },
    },
    {
      name: 'banned-packages',
      comment: 'Replaced by in-repo code: the better-auth bridge, ALS request context and OpenAPI generation.',
      severity: 'error',
      from: {},
      to: { path: '(^|/)(@thallesp/nestjs-better-auth|nestjs-cls|@nestjs/swagger)(/|$)' },
    },
    {
      name: 'not-to-unresolvable',
      comment: 'An import that does not resolve would slip past every other rule.',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(dist|build|out|\\.next|coverage|test-results|playwright-report)/|\\.gen\\.ts$' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.depcruise.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings'],
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.d.ts', '.json'],
    },
    reporterOptions: { text: { highlightFocused: true } },
  },
};
