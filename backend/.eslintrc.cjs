module.exports = {
  root: true,
  env: { node: true, es2022: true },
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
  ignorePatterns: ['dist', 'node_modules', '.eslintrc.cjs'],
  parser: '@typescript-eslint/parser',
  // ponytail: @typescript-eslint 7.x officially supports TS <5.6; bump to v8 (flat config) to silence for real.
  parserOptions: { ecmaVersion: 2022, sourceType: 'module', warnOnUnsupportedTypeScriptVersion: false },
  rules: {
    // Same as the frontend: tolerated for now, reported as warnings.
    '@typescript-eslint/no-explicit-any': 'warn',
    // A leading underscore marks a deliberately unused binding (Express error handler arity, rest-omit).
    '@typescript-eslint/no-unused-vars': ['error', {
      argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_', ignoreRestSiblings: true,
    }],
  },
}
