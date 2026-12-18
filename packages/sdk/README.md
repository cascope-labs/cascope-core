# @cascope/sdk

API client, report formatter and the `cascope` command for [CAScope](https://github.com/cascope-labs/cascope-core) token reports. Read-only: it never signs or sends anything.

Not on npm yet. From the cascope-core folder, after `pnpm install && pnpm build`:

```bash
pnpm --filter @cascope/core --filter @cascope/sdk exec pnpm pack --pack-destination "$PWD"
```

Then in your project, `npm install` the two `.tgz` files.

```js
import { makeClient, scan } from "@cascope/core";
import { formatReport } from "@cascope/sdk";

const report = await scan(makeClient("bsc"), "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82");
console.log(formatReport(report));
```

Use `new CascopeClient({ baseUrl })` to go through an API instead. `not_detected` does not mean absent: please never show it as "safe".
