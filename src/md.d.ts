// esbuild bundles *.md files as their raw text (see the build script's --loader).
declare module '*.md' {
  const content: string
  export default content
}
