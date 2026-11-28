// esbuild inject shim：让 React 等库拿到的 process.env.NODE_ENV 为 "production"
export const process = { env: { NODE_ENV: 'production' } };
