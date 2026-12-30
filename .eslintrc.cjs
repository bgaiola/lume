/**
 * Root ESLint config for the Lume monorepo.
 * Each app/package can extend this and add its own rules.
 */
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
  },
  plugins: ['@typescript-eslint', 'import'],
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended', 'prettier'],
  env: {
    node: true,
    es2022: true,
  },
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
    ],
    '@typescript-eslint/consistent-type-imports': [
      'error',
      { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
    ],
    'no-console': ['warn', { allow: ['warn', 'error'] }],
    eqeqeq: ['error', 'always'],
    curly: ['error', 'all'],
    'import/order': [
      'warn',
      {
        groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index'],
        'newlines-between': 'always',
        alphabetize: { order: 'asc', caseInsensitive: true },
      },
    ],
  },
  overrides: [
    {
      // What is for a browser. See scripts/site/browsers.mjs for the oldest ones. An application
      // that extends this file looks for them from its own folder.
      files: ['src/**', 'packages/*/src/**'],
      rules: {
        'no-restricted-syntax': [
          'error',
          {
            selector: 'Literal[regex.pattern=/\\(\\?<[=!]/]',
            message: 'Safari cannot read an expression that looks behind until 16.4.',
          },
          {
            // Chrome 156 began to answer `scrollTo` with a promise, and every page that did this broke.
            selector:
              'CallExpression[callee.name=/^use(Layout)?Effect$/] > ArrowFunctionExpression > CallExpression.body',
            message: 'What an effect returns is called later. Write it inside braces.',
          },
          {
            // What is drawn here is always read afterwards, to be sent or kept as a file.
            selector:
              "CallExpression[callee.property.name='getContext'][arguments.0.value='2d']:not(:has(Property[key.name='willReadFrequently'][value.value=true]))",
            message: 'Safari 27 gives no pictures of a canvas without willReadFrequently.',
          },
        ],
      },
    },
  ],
  ignorePatterns: [
    'node_modules',
    'dist',
    'build',
    '.next',
    '.turbo',
    'coverage',
    '*.config.js',
    '*.config.cjs',
    '*.config.mjs',
  ],
};
