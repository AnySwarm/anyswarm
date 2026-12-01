# GitHub Issues Service

The adapter uses the Host's installed `gh` executable and a Host-only credential. It sends a fixed argument vector for one repository and returns issue numbers and titles. The Agent uses the Bridge and can run without local tools.

```ts
import { ServiceRegistry } from '@luna-shi/anyswarm';
import { ghIssuesService } from './index.js';

const services = new ServiceRegistry();
services.register('github', ghIssuesService({
  repository: 'OWNER/REPO',
  token: process.env.GH_TOKEN!,
}));

const profile = {
  model: 'default', image: 'your-worker-image', writable: false,
  tools: [],
  services: { github: ['list_issues'] },
};
```

Pass the registry and Profile to your Pi Runtime. The Agent sees a native `github.list_issues` tool and can use it with `{ "repository": "OWNER/REPO", "limit": 5 }`. Repository mismatches return `NOT_ALLOWED`. CLI stderr and the credential stay on the Host.
