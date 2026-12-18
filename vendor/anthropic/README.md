anthropic.min.mjs is the official Anthropic TypeScript/JavaScript SDK, `@anthropic-ai/sdk` 1.22.0,
bundled into one browser ES module so the app needs no build step and no CDN:

    npm install @anthropic-ai/sdk@1.22.0 esbuild
    # entry.mjs re-exports the client and its error classes from '@anthropic-ai/sdk'
    npx esbuild entry.mjs --bundle --format=esm --platform=browser --target=es2020 --minify --legal-comments=eof --outfile=anthropic.min.mjs

The bundle also contains the SDK's own dependencies: @opentelemetry/api 1.10.0 (Apache-2.0),
standardwebhooks 1.3.0 (MIT), @stablelib/base64 1.0.1 (MIT) and fast-sha256 1.3.0 (Unlicense).
The SDK is licensed under the Apache License 2.0 (LICENSE).
