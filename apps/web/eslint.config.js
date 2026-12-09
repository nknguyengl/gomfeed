// eslint-config-next does not load with TypeScript 7 (typescript-eslint has no TS 7 support), so the
// Babel parser (syntax only, no type information) reads the TS/TSX sources and the Next and React
// Hooks plugins are wired by hand. Type-aware checks run in tsgo.
import babelParser from '@babel/eslint-parser';
import nextPlugin from '@next/eslint-plugin-next';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  // components/ui and components/reui are installed by the shadcn CLI and kept as shipped; their
  // eslint-disable comments name plugins this config does not load.
  {
    ignores: ['.next/**', 'next-env.d.ts', 'test-results/**', 'src/components/ui/**', 'src/components/reui/**'],
  },
  {
    files: ['**/*.{js,mjs,ts,tsx}'],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: { babelrc: false, configFile: false, parserOpts: { plugins: ['typescript', 'jsx'] } },
      },
    },
    plugins: { '@next/next': nextPlugin, 'react-hooks': reactHooks },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  // Organization endpoints take an organizationId that defaults to the session's active one, not
  // the workspace of the URL; the wrappers in auth-client.ts always pass the workspace on screen.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/lib/auth-client.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.name='authClient'][property.name='organization']",
          message:
            'Call organization endpoints through orgApi(ws) or workspaceAuth in lib/auth-client.ts, which always pass the workspace of the URL as organizationId.',
        },
        {
          selector: "VariableDeclarator[init.name='authClient'] > ObjectPattern > Property[key.name='organization']",
          message: 'Do not destructure authClient.organization; use orgApi(ws) or workspaceAuth from lib/auth-client.ts.',
        },
      ],
    },
  },
];
