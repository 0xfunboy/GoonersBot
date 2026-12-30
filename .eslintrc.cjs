/* eslint config for GoonersBot (TypeScript, strict) */
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2023,
    sourceType: 'module',
  },
  plugins: ['@typescript-eslint'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'prettier',
  ],
  env: {
    node: true,
    es2023: true,
  },
  ignorePatterns: [
    'dist/',
    'node_modules/',
    '_tg_rp_bot_source/',
    'scripts/',
    'vendor/',
    'third_party/',
    '*.cjs',
  ],
  rules: {
    '@typescript-eslint/no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
    ],
    '@typescript-eslint/no-explicit-any': 'warn',
    '@typescript-eslint/explicit-function-return-type': 'off',
    'no-console': 'warn',
  },
  overrides: [
    {
      files: ['src/brain/**/*.ts'],
      rules: {
        'no-restricted-imports': ['error', {patterns: ['grammy', 'grammy/*', '**/telegram/**']}],
      },
    },
    {
      files: ['tests/**/*.ts'],
      env: { node: true },
      rules: {
        '@typescript-eslint/no-explicit-any': 'off',
      },
    },
  ],
};
