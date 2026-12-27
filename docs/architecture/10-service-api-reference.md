# 10. Complete Service and capability reference

This inventory lists the repository-controlled API declarations for this tree. The services chapter explains request handling, durable state changes, Runtime intervention and failure behavior. [Services](04-services.md) · [Source coverage](12-code-coverage.md)

Core validates Service input and output using strict JSON Schema. The public declaration inventory below covers registration, provider configuration, replies and lifecycle and observation hooks. The normalized domain manifests and field explanations in this chapter describe TaskPool and its retained transports. Domain handlers apply their own identity, state and authorization rules. [Core Service dispatch](15-core-runtime.md#service-v2-registration-discovery-and-invocation)

## How to read an entry

| Field | Meaning in this implementation |
|---|---|
| `name` / `operation` | Named capability and dispatched handler operation. The Pi tool name is `anyswarm_` followed by the profile's disambiguated `tool_name`. |
| `audience` | Which Session roles may see/call it; currently `bound` and `recovery`. |
| `context` | Context needed by Bridge; non-catalog registered operations with nonempty context normally require a current Task/Execution, except taking a Task. |
| `requires_binding` | Additional binding check enforced by Registry and HTTP host, used by Mathlib Search. |
| `idempotent` | Manifest declaration. Durable Task/Context replay uses the operation ID and entire request fingerprint; this flag alone does not implement replay. |
| `input_schema` / `output_schema` | Full advertised schemas, including required fields, unions, enums, limits and openness. |
| `help` | Complete registered usage text/ref. Whether the full text reaches a particular prompt is documented in [08 Prompts](08-prompts.md). |
| `errors` | Declared error list; built-in manifests use an empty list even though handlers can return domain errors. The complete shared vocabulary is reproduced below. |
| `method` / `path` | HTTP route for a hosted provider. In-process adapters use the same capability identity without an HTTP request. |

## Updating this reference

After changing catalogs, capability selection, manifests, schemas or error vocabulary, run `node dist/scripts/generate-architecture-api.js` and review the generated differences. `node dist/scripts/generate-architecture-api.js --check` detects stale generated content without changing it. A successful check detects declaration drift; it does not prove that the explanatory text or runtime behavior is correct.

Internal Services use `AnySwarmError`. The former class/helper exports and the diagnostic error name `AnySwarmError` remain for consumers of the previous names. Structured error codes are listed below.

<!-- BEGIN GENERATED REFERENCE -->

## Generated API inventory

This section is generated from executable exports and checked against the source hashes below. It contains declarations; call-time behavior and known differences are explained in [Services](04-services.md), [Mission and Task](03-mission-task.md), and [Workspace](05-workspace-continuity.md).

| Source | SHA-256 |
|---|---|
| [use-cases/taskpool/services/service-catalog.ts](../../use-cases/taskpool/services/service-catalog.ts) | `95a40ad4932aef8b5a1183d8b57e91bf514d19c089a43cbf1e0d8b93d3fdd2c6` |
| [use-cases/taskpool/services/builtin-registry.ts](../../use-cases/taskpool/services/builtin-registry.ts) | `095a61e9242fcc37d88bf18758881b280317b8040a8c38a0fc8cac41aa894306` |
| [use-cases/taskpool/deploy/service-hosts/service-manifest.ts](../../use-cases/taskpool/deploy/service-hosts/service-manifest.ts) | `abfe35f57736c2722982d0c20b7fb84d5e17826e5a08e53d675edccefea0ab4e` |
| [use-cases/taskpool/deploy/service-hosts/service-registry.ts](../../use-cases/taskpool/deploy/service-hosts/service-registry.ts) | `749b0915a83a09813f07b926a129be6948e80bb2cb9763c83bba0771929484d5` |
| [test-support/taskpool-legacy/capability-profile.ts](../../test-support/taskpool-legacy/capability-profile.ts) | `61e16c8ce73b18d657e13b42d230776fe0fa94f6f4698dcc751f704d4158b7ea` |
| [test-support/taskpool-legacy/services-bridge.ts](../../test-support/taskpool-legacy/services-bridge.ts) | `c63d2f005ff8b803c3af27ef9589e8de05455838c818c0faa688159441ca92a1` |
| [examples/services/mathlib-search/service.json](../../examples/services/mathlib-search/service.json) | `caecf2c6344e0f2777b7135a3c6a7fccb3f93d618d11430480b800551038bfae` |
| [src/errors.ts](../../src/errors.ts) | `c2b15623faa55162f9e0474b9810d1c5f1eea6255520cd423b0dad155511dc65` |
| [src/contracts/sdk.ts](../../src/contracts/sdk.ts) | `d3266592e95f432203c3cffee1ec487b4b4189df6d46cfc7bacb0af4c43d9c04` |
| [src/contracts/ports.ts](../../src/contracts/ports.ts) | `d522ee71bde8462f907c8d6f75e9598ac4ad5e73da1c1a11501c4d3cb3885f07` |
| [src/build/index.ts](../../src/build/index.ts) | `79c0bbbf48c4251f453197765aad5751378572ba40c248f1ed8e7f9c260096d4` |
| [src/run/index.ts](../../src/run/index.ts) | `9c8242a0799414bea19d17b569678bc2b79d600aaead2bfc4e5f1f39cb6fdce4` |
| [src/run/options.ts](../../src/run/options.ts) | `69b735f81e0ab8b46c546d824dba8906293ec733d23d5b7fd73cb930564eb084` |
| [src/gateway/index.ts](../../src/gateway/index.ts) | `3901b8cf9523f9445ee428fc12ee7890e795ab8ec177b6bdc033a2a19b3c71cc` |
| [src/gateway/transport.ts](../../src/gateway/transport.ts) | `225e495ce8a2c54dc5f31e1b7fdd73b393fe359c65c0e4f3533c6a7b3f6aa967` |
| [src/process/index.ts](../../src/process/index.ts) | `5c45fccde2814e957db0bd050815ac8becc93593d72605a8ab77167a110ab6f9` |
| [src/process/store.ts](../../src/process/store.ts) | `99152edb92dfbc140d42a7248882509416e0f0fc294010d80afe37e7f15cb6c5` |
| [src/analysis/index.ts](../../src/analysis/index.ts) | `778258610bf0702d5626baa690ddeec830626464683f87007c3515f855971f50` |
| [src/adapters/index.ts](../../src/adapters/index.ts) | `569733f668d2ffb33dbc4224de61521ebe33d5d2660a78ebc251dec57954df6d` |
| [src/core/runtime.ts](../../src/core/runtime.ts) | `f7eb21680c0f137c025c596ff14717637ff7094584c45ed152436ea799c7249c` |
| [src/core/index.ts](../../src/core/index.ts) | `4d495acb965ff3ece9a44ce34712fb4d8f57ea17dd9859a6eb496e30043c9bcd` |
| [src/core/types.ts](../../src/core/types.ts) | `9245229cd72d6408cb0fe801b8e0181603d5afcb27c50fb689a2e8e404d446d5` |
| [src/core/services.ts](../../src/core/services.ts) | `5accc123c4c681a3c4d7aadad616e44e83725b52aead10250b172b127f784b1e` |
| [src/core/service-types.ts](../../src/core/service-types.ts) | `f30edaca5a6fe5d40b3ba90f49210af32aca3b773f74ff005fa0823556d21e93` |
| [src/core/service-lifecycle-types.ts](../../src/core/service-lifecycle-types.ts) | `d2eef2921b59ed7fdb6bbf91ee44802e96996bed85277c3f01193aad19767570` |
| [src/core/service-observation-types.ts](../../src/core/service-observation-types.ts) | `150ea4a963166f7de86d0158f19e032f9518109fc2ad97cdfd6131ad1c429dc5` |
| [src/core/service-process.ts](../../src/core/service-process.ts) | `80ce634ac724c9bcff9ecd9b719266f70d8daeece3e3db92f557c67c94b91684` |
| [src/core/mcp-service.ts](../../src/core/mcp-service.ts) | `ea2cd9865f6252413ea52ee787d357c485470eb2328aaaee029986ed9d01a485` |
| [src/core/sandbox/opensandbox-backend.ts](../../src/core/sandbox/opensandbox-backend.ts) | `14eb1d758acbc59ecad2aba7d12c288b5ff33d224710973e59543bd678d9cc10` |
| [src/core/sandbox/executor-driver.ts](../../src/core/sandbox/executor-driver.ts) | `6b3a8a1d93c5bbca00f2df00d75d593344cd02d642e563391e58910a70dbe828` |
| [src/core/backend-config.ts](../../src/core/backend-config.ts) | `be1c5c7db4876f5632f6f855af3e16e8f59c46a5a76b3f27a934508e15cbdf47` |
| [src/core/sandbox/opensandbox-provider.ts](../../src/core/sandbox/opensandbox-provider.ts) | `e44a105a762c1f12140ea58cf4222ddf9cea57b6b5a0951b25eaeb05a32e05c7` |
| [src/core/sandbox/sandbox-connection.ts](../../src/core/sandbox/sandbox-connection.ts) | `4ff883bc9b4b30737bd2b737f26e8079122e48b1856a373356236a4fa3930449` |

### TaskPool command operation surface

TaskPool Profiles invoke these domain operations with the protected swarm CLI. This inventory describes TaskPool declarations. Core automatically registers the separate agent Service; it requires explicit grants and participates in the Profile tool modes. See [Default Services](../en/services.md#default-services-and-agent-control).

| Capability identity | Service | Operation |
|---|---|---|
| `catalog.catalog_get_service_metadata` | `catalog` | `get_service_metadata` |
| `catalog.catalog_list_services` | `catalog` | `list_services` |
| `catalog.catalog_list_tools` | `catalog` | `list_tools` |
| `context.consume_materials` | `context` | `consume_materials` |
| `context.context_get_material` | `context` | `context_get_material` |
| `context.context_publish_material` | `context` | `context_publish_material` |
| `context.context_search_materials` | `context` | `context_search_materials` |
| `context.material_dispute` | `context` | `material_dispute` |
| `context.material_supersede` | `context` | `material_supersede` |
| `context.material_unsupersede` | `context` | `material_unsupersede` |
| `context.read_materials` | `context` | `read_materials` |
| `judge.judge_get_check_result` | `judge` | `get_check_result` |
| `judge.judge_workspace_check` | `judge` | `workspace_check` |
| `task.agent_exit` | `task` | `agent_exit` |
| `task.mission_get` | `task` | `mission_get` |
| `task.mission_submission_get` | `task` | `mission_submission_get` |
| `task.mission_submit` | `task` | `mission_submit` |
| `task.task_cancel` | `task` | `task_cancel` |
| `task.task_dependency_replace` | `task` | `task_dependency_replace` |
| `task.task_feedback` | `task` | `task_feedback` |
| `task.task_finish` | `task` | `task_finish` |
| `task.task_link_material` | `task` | `task_link_material` |
| `task.task_list` | `task` | `task_list` |
| `task.task_revise` | `task` | `task_revise` |
| `task.task_status` | `task` | `task_status` |
| `task.task_take` | `task` | `task_take` |
| `task.task_view` | `task` | `task_view` |
| `task.workspace_current_diff` | `task` | `workspace_current_diff` |
| `task.workspace_merge` | `task` | `workspace_merge` |
| `task.workspace_public_diff` | `task` | `workspace_public_diff` |
| `task.workspace_public_files` | `task` | `workspace_public_files` |
| `task.workspace_public_history` | `task` | `workspace_public_history` |
| `task.workspace_public_read` | `task` | `workspace_public_read` |
| `task.workspace_public_search` | `task` | `workspace_public_search` |
| `task.workspace_public_view` | `task` | `workspace_public_view` |
| `task.workspace_save` | `task` | `workspace_save` |
| `task.workspace_status` | `task` | `workspace_status` |

### Service Catalog: 3 registered capabilities

Exact normalized built-in manifest metadata:

```json
{
  "manifest_version": "1",
  "service_id": "catalog",
  "id": "catalog",
  "title": "Service Catalog",
  "purpose": "Role-scoped Service and capability discovery.",
  "provider_version": "builtin-1",
  "contract_version": "1",
  "endpoint": {
    "transport": "in-process"
  },
  "metadata": {},
  "health": {
    "path": "/healthz"
  },
  "readiness": {
    "path": "/readyz"
  },
  "manifest_hash": "5f1bf6f29b1bc78c7945ce8706b1f871566ba17ffa1dc7c924971d7c7a90cce7"
}
```

#### catalog.catalog_list_services

List every available AnySwarm Service and its tool count.

```json
{
  "name": "catalog_list_services",
  "operation": "list_services",
  "description": "List every available AnySwarm Service and its tool count.",
  "input_schema": {
    "type": "object",
    "properties": {},
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "public-read",
  "help": {
    "when": "List every available AnySwarm Service and its tool count.",
    "ref": "service://catalog/list_services",
    "text": "Purpose: Role-scoped Service and capability discovery.\nUse when: List every available AnySwarm Service and its tool count.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/list_services",
  "errors": []
}
```

#### catalog.catalog_get_service_metadata

Read one Service description and its complete named tool metadata.

```json
{
  "name": "catalog_get_service_metadata",
  "operation": "get_service_metadata",
  "description": "Read one Service description and its complete named tool metadata.",
  "input_schema": {
    "type": "object",
    "required": [
      "service"
    ],
    "properties": {
      "service": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "public-read",
  "help": {
    "when": "Read one Service description and its complete named tool metadata.",
    "ref": "service://catalog/get_service_metadata",
    "text": "Purpose: Role-scoped Service and capability discovery.\nUse when: Read one Service description and its complete named tool metadata.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/get_service_metadata",
  "errors": []
}
```

#### catalog.catalog_list_tools

List all named Service tools or only the tools owned by one Service.

```json
{
  "name": "catalog_list_tools",
  "operation": "list_tools",
  "description": "List all named Service tools or only the tools owned by one Service.",
  "input_schema": {
    "type": "object",
    "properties": {
      "service": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "public-read",
  "help": {
    "when": "List all named Service tools or only the tools owned by one Service.",
    "ref": "service://catalog/list_tools",
    "text": "Purpose: Role-scoped Service and capability discovery.\nUse when: List all named Service tools or only the tools owned by one Service.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/list_tools",
  "errors": []
}
```

### Task Service: 24 registered capabilities

Exact normalized built-in manifest metadata:

```json
{
  "manifest_version": "1",
  "service_id": "task",
  "id": "task",
  "title": "Task Service",
  "purpose": "Durable Task goals, takes, structure, and completion evidence.",
  "provider_version": "builtin-1",
  "contract_version": "1",
  "endpoint": {
    "transport": "in-process"
  },
  "metadata": {},
  "health": {
    "path": "/healthz"
  },
  "readiness": {
    "path": "/readyz"
  },
  "manifest_hash": "fe83cedd8d96df5f0ff48ab7a4b1e0940bb4200817470b08e87184bbc27ec0c7"
}
```

#### task.agent_exit

End this unbound Agent after finding no useful work or exhausting its selection budget. Runtime releases the Core after confirmed cleanup.

```json
{
  "name": "agent_exit",
  "operation": "agent_exit",
  "description": "End this unbound Agent after finding no useful work or exhausting its selection budget. Runtime releases the Core after confirmed cleanup.",
  "input_schema": {
    "type": "object",
    "required": [
      "reason"
    ],
    "properties": {
      "reason": {
        "type": "string",
        "enum": [
          "no-work",
          "selection-budget"
        ]
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [],
  "requires_binding": false,
  "scope": "task-write",
  "help": {
    "when": "End this unbound Agent after finding no useful work or exhausting its selection budget. Runtime releases the Core after confirmed cleanup.",
    "ref": "service://task/agent_exit",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: End this unbound Agent after finding no useful work or exhausting its selection budget. Runtime releases the Core after confirmed cleanup.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/agent_exit",
  "errors": []
}
```

#### task.task_status

Read Mission counts and bounded Task and eligibility previews; use Task list to continue discovery.

```json
{
  "name": "task_status",
  "operation": "task_status",
  "description": "Read Mission counts and bounded Task and eligibility previews; use Task list to continue discovery.",
  "input_schema": {
    "type": "object",
    "required": [
      "mission_id"
    ],
    "properties": {
      "mission_id": {
        "type": "string"
      },
      "states": {
        "type": "array",
        "items": {
          "type": "string"
        }
      },
      "limit": {
        "type": "integer",
        "minimum": 1,
        "maximum": 100
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "task-read",
  "help": {
    "when": "Read Mission counts and bounded Task and eligibility previews; use Task list to continue discovery.",
    "ref": "service://task/task_status",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Read Mission counts and bounded Task and eligibility previews; use Task list to continue discovery.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/task_status",
  "errors": []
}
```

#### task.task_take

Take an existing Task in this Mission using the caller Agent and Core.

```json
{
  "name": "task_take",
  "operation": "task_take",
  "description": "Take an existing Task in this Mission using the caller Agent and Core.",
  "input_schema": {
    "type": "object",
    "required": [
      "task_id"
    ],
    "properties": {
      "task_id": {
        "type": "string"
      },
      "take_key": {
        "type": "string"
      },
      "input_material_refs": {
        "type": "array",
        "items": {
          "type": "string"
        }
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "task-write",
  "help": {
    "when": "Take an existing Task in this Mission using the caller Agent and Core.",
    "ref": "service://task/task_take",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Take an existing Task in this Mission using the caller Agent and Core.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/task_take",
  "errors": []
}
```

#### task.task_feedback

Record this Execution's durable decision and action for delivered feedback; another Execution may retain its own handling state.

```json
{
  "name": "task_feedback",
  "operation": "task_feedback",
  "description": "Record this Execution's durable decision and action for delivered feedback; another Execution may retain its own handling state.",
  "input_schema": {
    "type": "object",
    "required": [
      "notification_id",
      "decision",
      "action"
    ],
    "properties": {
      "notification_id": {
        "type": "string"
      },
      "decision": {
        "type": "string"
      },
      "action": {
        "type": "string"
      },
      "details": {
        "type": "object"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "task-write",
  "help": {
    "when": "Record this Execution's durable decision and action for delivered feedback; another Execution may retain its own handling state.",
    "ref": "service://task/task_feedback",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Record this Execution's durable decision and action for delivered feedback; another Execution may retain its own handling state.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/task_feedback",
  "errors": []
}
```

#### task.task_list

Search bounded Task summaries across states; follow next_cursor and read Task detail before taking work.

```json
{
  "name": "task_list",
  "operation": "task_list",
  "description": "Search bounded Task summaries across states; follow next_cursor and read Task detail before taking work.",
  "input_schema": {
    "type": "object",
    "properties": {
      "mission_id": {
        "type": "string"
      },
      "query": {
        "type": "string"
      },
      "state": {
        "type": "string"
      },
      "states": {
        "type": "array",
        "items": {
          "type": "string"
        },
        "minItems": 1,
        "maxItems": 16
      },
      "available_only": {
        "type": "boolean"
      },
      "limit": {
        "type": "integer",
        "minimum": 1,
        "maximum": 100
      },
      "cursor": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "task-read",
  "help": {
    "when": "Search bounded Task summaries across states; follow next_cursor and read Task detail before taking work.",
    "ref": "service://task/task_list",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Search bounded Task summaries across states; follow next_cursor and read Task detail before taking work.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/task_list",
  "errors": []
}
```

#### task.task_view

Read a Task contract, gap and priority, dependencies, Executions and Materials. Continue contract history using contract_history_page.next_after_version.

```json
{
  "name": "task_view",
  "operation": "task_view",
  "description": "Read a Task contract, gap and priority, dependencies, Executions and Materials. Continue contract history using contract_history_page.next_after_version.",
  "input_schema": {
    "type": "object",
    "properties": {
      "task_id": {
        "type": "string"
      },
      "contract_history_after_version": {
        "type": "integer",
        "minimum": 0
      },
      "contract_history_limit": {
        "type": "integer",
        "minimum": 1,
        "maximum": 100
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "task-read",
  "help": {
    "when": "Read a Task contract, gap and priority, dependencies, Executions and Materials. Continue contract history using contract_history_page.next_after_version.",
    "ref": "service://task/task_view",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Read a Task contract, gap and priority, dependencies, Executions and Materials. Continue contract history using contract_history_page.next_after_version.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/task_view",
  "errors": []
}
```

#### task.task_revise

An UNBOUND Agent may revise an open, unowned Task in its Mission, including previously executed work. Supply observed contract/state versions and a reason. Running, preparing, cleaning up and closed responsibilities are protected; old Executions retain their original contract.

```json
{
  "name": "task_revise",
  "operation": "task_revise",
  "description": "An UNBOUND Agent may revise an open, unowned Task in its Mission, including previously executed work. Supply observed contract/state versions and a reason. Running, preparing, cleaning up and closed responsibilities are protected; old Executions retain their original contract.",
  "input_schema": {
    "type": "object",
    "required": [
      "task_id",
      "expected_spec_version",
      "expected_state_version",
      "reason",
      "changes"
    ],
    "properties": {
      "task_id": {
        "type": "string"
      },
      "expected_spec_version": {
        "type": "integer",
        "minimum": 1
      },
      "expected_state_version": {
        "type": "integer",
        "minimum": 0
      },
      "reason": {
        "type": "string",
        "minLength": 1
      },
      "changes": {
        "type": "object",
        "minProperties": 1,
        "properties": {
          "summary": {
            "type": "string",
            "minLength": 1,
            "maxLength": 240
          },
          "gap": {
            "type": "string",
            "minLength": 1,
            "maxLength": 4000
          },
          "expected_output": {
            "type": "string",
            "minLength": 1,
            "maxLength": 4000
          },
          "acceptance_conditions": {
            "oneOf": [
              {
                "type": "array",
                "minItems": 1
              },
              {
                "type": "object",
                "minProperties": 1
              }
            ]
          },
          "priority": {
            "oneOf": [
              {
                "type": "string",
                "enum": [
                  "high",
                  "medium",
                  "low"
                ]
              },
              {
                "type": "integer",
                "minimum": 0,
                "maximum": 2
              }
            ]
          },
          "depends_on": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "input_material_refs": {
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            },
            "maxItems": 100
          },
          "workspace": {
            "type": "object"
          },
          "base_revision": {
            "type": "string",
            "pattern": "^[0-9]+[.][0-9]+$"
          },
          "task_instructions": {
            "type": "string"
          }
        },
        "additionalProperties": false
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "task-write",
  "help": {
    "when": "An UNBOUND Agent may revise an open, unowned Task in its Mission, including previously executed work. Supply observed contract/state versions and a reason. Running, preparing, cleaning up and closed responsibilities are protected; old Executions retain their original contract.",
    "ref": "service://task/task_revise",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: An UNBOUND Agent may revise an open, unowned Task in its Mission, including previously executed work. Supply observed contract/state versions and a reason. Running, preparing, cleaning up and closed responsibilities are protected; old Executions retain their original contract.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/task_revise",
  "errors": []
}
```

#### task.task_link_material

Link an immutable Material to a Task. For a response, use the receiving Task as task_id; the authenticated Execution supplies the producer. An input link targets the current Task.

```json
{
  "name": "task_link_material",
  "operation": "task_link_material",
  "description": "Link an immutable Material to a Task. For a response, use the receiving Task as task_id; the authenticated Execution supplies the producer. An input link targets the current Task.",
  "input_schema": {
    "type": "object",
    "required": [
      "task_id",
      "material_id",
      "role"
    ],
    "properties": {
      "task_id": {
        "type": "string"
      },
      "material_id": {
        "type": "string"
      },
      "role": {
        "type": "string",
        "enum": [
          "input",
          "response",
          "handoff",
          "experience"
        ]
      },
      "receiving_task_id": {
        "type": "string",
        "description": "For a response this field is optional and must equal task_id when provided."
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "task-write",
  "help": {
    "when": "Link an immutable Material to a Task. For a response, use the receiving Task as task_id; the authenticated Execution supplies the producer. An input link targets the current Task.",
    "ref": "service://task/task_link_material",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Link an immutable Material to a Task. For a response, use the receiving Task as task_id; the authenticated Execution supplies the producer. An input link targets the current Task.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/task_link_material",
  "errors": []
}
```

#### task.task_finish

Persist a finish intent (done, incomplete, blocked, or cancelled). Cleanup closes the Execution before the Task is released; inspect Task detail for closure.

```json
{
  "name": "task_finish",
  "operation": "task_finish",
  "description": "Persist a finish intent (done, incomplete, blocked, or cancelled). Cleanup closes the Execution before the Task is released; inspect Task detail for closure.",
  "input_schema": {
    "type": "object",
    "required": [
      "outcome"
    ],
    "properties": {
      "outcome": {
        "type": "string",
        "enum": [
          "done",
          "incomplete",
          "blocked",
          "cancelled"
        ]
      },
      "material_ids": {
        "type": "array",
        "items": {
          "type": "string"
        }
      },
      "workspace_revision": {
        "type": "string"
      },
      "check_result_id": {
        "type": "string"
      },
      "handoff_material_id": {
        "type": "string"
      },
      "blocker": {
        "type": "object"
      },
      "wait_for": {
        "type": "string"
      },
      "replacement_task_id": {
        "type": "string"
      },
      "reason": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "task-write",
  "help": {
    "when": "Persist a finish intent (done, incomplete, blocked, or cancelled). Cleanup closes the Execution before the Task is released; inspect Task detail for closure.",
    "ref": "service://task/task_finish",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Persist a finish intent (done, incomplete, blocked, or cancelled). Cleanup closes the Execution before the Task is released; inspect Task detail for closure.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/task_finish",
  "errors": []
}
```

#### task.task_cancel

An UNBOUND Agent may cancel an open, unowned Task in its Mission using observed versions and a reason. Historical contracts remain readable; cancellation does not satisfy dependencies.

```json
{
  "name": "task_cancel",
  "operation": "task_cancel",
  "description": "An UNBOUND Agent may cancel an open, unowned Task in its Mission using observed versions and a reason. Historical contracts remain readable; cancellation does not satisfy dependencies.",
  "input_schema": {
    "type": "object",
    "required": [
      "task_id",
      "expected_spec_version",
      "expected_state_version",
      "reason"
    ],
    "properties": {
      "task_id": {
        "type": "string"
      },
      "expected_spec_version": {
        "type": "integer",
        "minimum": 1
      },
      "expected_state_version": {
        "type": "integer",
        "minimum": 0
      },
      "reason": {
        "type": "string"
      },
      "replacement_task_id": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "mission-write",
  "help": {
    "when": "An UNBOUND Agent may cancel an open, unowned Task in its Mission using observed versions and a reason. Historical contracts remain readable; cancellation does not satisfy dependencies.",
    "ref": "service://task/task_cancel",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: An UNBOUND Agent may cancel an open, unowned Task in its Mission using observed versions and a reason. Historical contracts remain readable; cancellation does not satisfy dependencies.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/task_cancel",
  "errors": []
}
```

#### task.task_dependency_replace

Replace one cancelled prerequisite of an unowned blocked Task, preserving every other dependency and historical edge.

```json
{
  "name": "task_dependency_replace",
  "operation": "task_dependency_replace",
  "description": "Replace one cancelled prerequisite of an unowned blocked Task, preserving every other dependency and historical edge.",
  "input_schema": {
    "type": "object",
    "required": [
      "task_id",
      "from_task_id",
      "to_task_id",
      "expected_spec_version",
      "expected_state_version",
      "reason"
    ],
    "properties": {
      "task_id": {
        "type": "string"
      },
      "from_task_id": {
        "type": "string"
      },
      "to_task_id": {
        "type": "string"
      },
      "expected_spec_version": {
        "type": "integer",
        "minimum": 1
      },
      "expected_state_version": {
        "type": "integer",
        "minimum": 0
      },
      "reason": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "mission-write",
  "help": {
    "when": "Replace one cancelled prerequisite of an unowned blocked Task, preserving every other dependency and historical edge.",
    "ref": "service://task/task_dependency_replace",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Replace one cancelled prerequisite of an unowned blocked Task, preserving every other dependency and historical edge.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/task_dependency_replace",
  "errors": []
}
```

#### task.workspace_public_view

Read the public Mission Workspace and current main.

```json
{
  "name": "workspace_public_view",
  "operation": "workspace_public_view",
  "description": "Read the public Mission Workspace and current main.",
  "input_schema": {
    "type": "object",
    "required": [
      "workspace_id"
    ],
    "properties": {
      "workspace_id": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "mission-read",
  "help": {
    "when": "Read the public Mission Workspace and current main.",
    "ref": "service://task/workspace_public_view",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Read the public Mission Workspace and current main.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_public_view",
  "errors": []
}
```

#### task.workspace_public_history

Read main history by default or all saved revisions, with provenance and bounded snapshot pagination.

```json
{
  "name": "workspace_public_history",
  "operation": "workspace_public_history",
  "description": "Read main history by default or all saved revisions, with provenance and bounded snapshot pagination.",
  "input_schema": {
    "type": "object",
    "required": [
      "workspace_id"
    ],
    "properties": {
      "workspace_id": {
        "type": "string"
      },
      "all": {
        "type": "boolean"
      },
      "producer_task_id": {
        "type": "string"
      },
      "producer_execution_id": {
        "type": "string"
      },
      "material_id": {
        "type": "string"
      },
      "path": {
        "type": "string"
      },
      "limit": {
        "type": "integer",
        "minimum": 1,
        "maximum": 100
      },
      "cursor": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "mission-read",
  "help": {
    "when": "Read main history by default or all saved revisions, with provenance and bounded snapshot pagination.",
    "ref": "service://task/workspace_public_history",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Read main history by default or all saved revisions, with provenance and bounded snapshot pagination.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_public_history",
  "errors": []
}
```

#### task.workspace_public_diff

Compare any two published Mission Workspace revisions, including unmerged saves. Pages pin both revisions.

```json
{
  "name": "workspace_public_diff",
  "operation": "workspace_public_diff",
  "description": "Compare any two published Mission Workspace revisions, including unmerged saves. Pages pin both revisions.",
  "input_schema": {
    "type": "object",
    "required": [
      "workspace_id",
      "from",
      "to"
    ],
    "properties": {
      "workspace_id": {
        "type": "string"
      },
      "from": {
        "type": "string"
      },
      "to": {
        "type": "string"
      },
      "path": {
        "type": "string"
      },
      "limit": {
        "type": "integer",
        "minimum": 1,
        "maximum": 100
      },
      "cursor": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "mission-read",
  "help": {
    "when": "Compare any two published Mission Workspace revisions, including unmerged saves. Pages pin both revisions.",
    "ref": "service://task/workspace_public_diff",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Compare any two published Mission Workspace revisions, including unmerged saves. Pages pin both revisions.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_public_diff",
  "errors": []
}
```

#### task.workspace_status

Inspect the current E tree, initial revision and saved lineage.

```json
{
  "name": "workspace_status",
  "operation": "workspace_status",
  "description": "Inspect the current E tree, initial revision and saved lineage.",
  "input_schema": {
    "type": "object",
    "required": [],
    "properties": {},
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "execution-read",
  "help": {
    "when": "Inspect the current E tree, initial revision and saved lineage.",
    "ref": "service://task/workspace_status",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Inspect the current E tree, initial revision and saved lineage.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_status",
  "errors": []
}
```

#### task.workspace_current_diff

Compare the current E tree with its last saved revision.

```json
{
  "name": "workspace_current_diff",
  "operation": "workspace_current_diff",
  "description": "Compare the current E tree with its last saved revision.",
  "input_schema": {
    "type": "object",
    "required": [],
    "properties": {},
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "execution-read",
  "help": {
    "when": "Compare the current E tree with its last saved revision.",
    "ref": "service://task/workspace_current_diff",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Compare the current E tree with its last saved revision.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_current_diff",
  "errors": []
}
```

#### task.mission_get

Read the current Mission goal and acceptance conditions.

```json
{
  "name": "mission_get",
  "operation": "mission_get",
  "description": "Read the current Mission goal and acceptance conditions.",
  "input_schema": {
    "type": "object",
    "required": [
      "mission_id"
    ],
    "properties": {
      "mission_id": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "mission-read",
  "help": {
    "when": "Read the current Mission goal and acceptance conditions.",
    "ref": "service://task/mission_get",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Read the current Mission goal and acceptance conditions.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/mission_get",
  "errors": []
}
```

#### task.workspace_public_files

List files in the immutable Mission Workspace revision before a Task is taken.

```json
{
  "name": "workspace_public_files",
  "operation": "workspace_public_files",
  "description": "List files in the immutable Mission Workspace revision before a Task is taken.",
  "input_schema": {
    "type": "object",
    "required": [
      "workspace_id"
    ],
    "properties": {
      "workspace_id": {
        "type": "string"
      },
      "revision": {
        "type": "string"
      },
      "path": {
        "type": "string"
      },
      "limit": {
        "type": "integer",
        "minimum": 1,
        "maximum": 100
      },
      "cursor": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "mission-read",
  "help": {
    "when": "List files in the immutable Mission Workspace revision before a Task is taken.",
    "ref": "service://task/workspace_public_files",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: List files in the immutable Mission Workspace revision before a Task is taken.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_public_files",
  "errors": []
}
```

#### task.workspace_public_read

Read one file from an immutable Mission Workspace revision before a Task is taken.

```json
{
  "name": "workspace_public_read",
  "operation": "workspace_public_read",
  "description": "Read one file from an immutable Mission Workspace revision before a Task is taken.",
  "input_schema": {
    "type": "object",
    "required": [
      "workspace_id",
      "path"
    ],
    "properties": {
      "workspace_id": {
        "type": "string"
      },
      "revision": {
        "type": "string"
      },
      "path": {
        "type": "string"
      },
      "max_bytes": {
        "type": "integer",
        "minimum": 1,
        "maximum": 10000000
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "mission-read",
  "help": {
    "when": "Read one file from an immutable Mission Workspace revision before a Task is taken.",
    "ref": "service://task/workspace_public_read",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Read one file from an immutable Mission Workspace revision before a Task is taken.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_public_read",
  "errors": []
}
```

#### task.workspace_public_search

Search text in an immutable Mission Workspace revision before a Task is taken.

```json
{
  "name": "workspace_public_search",
  "operation": "workspace_public_search",
  "description": "Search text in an immutable Mission Workspace revision before a Task is taken.",
  "input_schema": {
    "type": "object",
    "required": [
      "workspace_id",
      "query"
    ],
    "properties": {
      "workspace_id": {
        "type": "string"
      },
      "revision": {
        "type": "string"
      },
      "path": {
        "type": "string"
      },
      "query": {
        "type": "string",
        "maxLength": 1024
      },
      "max_results": {
        "type": "integer",
        "minimum": 1,
        "maximum": 500
      },
      "cursor": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "mission-read",
  "help": {
    "when": "Search text in an immutable Mission Workspace revision before a Task is taken.",
    "ref": "service://task/workspace_public_search",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Search text in an immutable Mission Workspace revision before a Task is taken.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_public_search",
  "errors": []
}
```

#### task.workspace_save

Save a complete public Mission Workspace file tree as an immutable revision without advancing main.

```json
{
  "name": "workspace_save",
  "operation": "workspace_save",
  "description": "Save a complete public Mission Workspace file tree as an immutable revision without advancing main.",
  "input_schema": {
    "type": "object",
    "properties": {
      "resolved": {
        "type": "boolean"
      },
      "material_ids": {
        "type": "array",
        "maxItems": 20,
        "uniqueItems": true,
        "items": {
          "type": "string"
        }
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "execution-write",
  "help": {
    "when": "Save a complete public Mission Workspace file tree as an immutable revision without advancing main.",
    "ref": "service://task/workspace_save",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Save a complete public Mission Workspace file tree as an immutable revision without advancing main.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_save",
  "errors": []
}
```

#### task.workspace_merge

Conditionally merge one complete public Workspace revision into main after conflict and check validation.

```json
{
  "name": "workspace_merge",
  "operation": "workspace_merge",
  "description": "Conditionally merge one complete public Workspace revision into main after conflict and check validation.",
  "input_schema": {
    "type": "object",
    "required": [
      "from"
    ],
    "properties": {
      "from": {
        "type": "string",
        "pattern": "^\\d+\\.\\d+$"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "execution-write",
  "help": {
    "when": "Conditionally merge one complete public Workspace revision into main after conflict and check validation.",
    "ref": "service://task/workspace_merge",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Conditionally merge one complete public Workspace revision into main after conflict and check validation.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_merge",
  "errors": []
}
```

#### task.mission_submit

Freeze the selected Workspace main revision and immutable Material/checker inputs for Mission acceptance.

```json
{
  "name": "mission_submit",
  "operation": "mission_submit",
  "description": "Freeze the selected Workspace main revision and immutable Material/checker inputs for Mission acceptance.",
  "input_schema": {
    "type": "object",
    "required": [
      "material_ids"
    ],
    "properties": {
      "material_ids": {
        "type": "array",
        "maxItems": 100,
        "uniqueItems": true,
        "items": {
          "type": "string"
        }
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [],
  "requires_binding": false,
  "scope": "mission-write",
  "help": {
    "when": "Freeze the selected Workspace main revision and immutable Material/checker inputs for Mission acceptance.",
    "ref": "service://task/mission_submit",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Freeze the selected Workspace main revision and immutable Material/checker inputs for Mission acceptance.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/mission_submit",
  "errors": []
}
```

#### task.mission_submission_get

Read the durable Mission submission state and its immutable acceptance snapshot.

```json
{
  "name": "mission_submission_get",
  "operation": "mission_submission_get",
  "description": "Read the durable Mission submission state and its immutable acceptance snapshot.",
  "input_schema": {
    "type": "object",
    "required": [
      "mission_id"
    ],
    "properties": {
      "mission_id": {
        "type": "string"
      },
      "submission_id": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "mission-read",
  "help": {
    "when": "Read the durable Mission submission state and its immutable acceptance snapshot.",
    "ref": "service://task/mission_submission_get",
    "text": "Purpose: Durable Task goals, takes, structure, and completion evidence.\nUse when: Read the durable Mission submission state and its immutable acceptance snapshot.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/mission_submission_get",
  "errors": []
}
```

### Context Service: 8 registered capabilities

Exact normalized built-in manifest metadata:

```json
{
  "manifest_version": "1",
  "service_id": "context",
  "id": "context",
  "title": "Context Service",
  "purpose": "Versioned shared Materials and provenance.",
  "provider_version": "builtin-1",
  "contract_version": "1",
  "endpoint": {
    "transport": "in-process"
  },
  "metadata": {},
  "health": {
    "path": "/healthz"
  },
  "readiness": {
    "path": "/readyz"
  },
  "manifest_hash": "5185c188b03c5327bca01a9653f18a4ed364b88326243ddbdd1024b460e17a23"
}
```

#### context.read_materials

List one page of shared Material summaries. Use an exact Material ID to read its complete content.

```json
{
  "name": "read_materials",
  "operation": "read_materials",
  "description": "List one page of shared Material summaries. Use an exact Material ID to read its complete content.",
  "input_schema": {
    "type": "object",
    "properties": {
      "mission_id": {
        "type": "string"
      },
      "material_id": {
        "type": "string"
      },
      "task_id": {
        "type": "string"
      },
      "producer_task_id": {
        "type": "string"
      },
      "producer_execution_id": {
        "type": "string"
      },
      "include_history": {
        "type": "boolean"
      },
      "limit": {
        "type": "integer",
        "minimum": 1,
        "maximum": 100
      },
      "cursor": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "public-read",
  "help": {
    "when": "List one page of shared Material summaries. Use an exact Material ID to read its complete content.",
    "ref": "service://context/read_materials",
    "text": "Purpose: Versioned shared Materials and provenance.\nUse when: List one page of shared Material summaries. Use an exact Material ID to read its complete content.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/read_materials",
  "errors": []
}
```

#### context.consume_materials

Record which bounded shared Material IDs this Execution used for a route, Task, Workspace source, or integration action.

```json
{
  "name": "consume_materials",
  "operation": "consume_materials",
  "description": "Record which bounded shared Material IDs this Execution used for a route, Task, Workspace source, or integration action.",
  "input_schema": {
    "type": "object",
    "required": [
      "material_ids",
      "action",
      "impact"
    ],
    "properties": {
      "material_ids": {
        "type": "array",
        "minItems": 1,
        "maxItems": 100,
        "items": {
          "type": "string",
          "minLength": 1
        }
      },
      "action": {
        "type": "string",
        "enum": [
          "route",
          "task",
          "workspace",
          "integration"
        ]
      },
      "impact": {
        "type": "string",
        "minLength": 1,
        "maxLength": 2000
      },
      "action_ref": {
        "type": [
          "string",
          "null"
        ]
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "execution-write",
  "help": {
    "when": "Record which bounded shared Material IDs this Execution used for a route, Task, Workspace source, or integration action.",
    "ref": "service://context/consume_materials",
    "text": "Purpose: Versioned shared Materials and provenance.\nUse when: Record which bounded shared Material IDs this Execution used for a route, Task, Workspace source, or integration action.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/consume_materials",
  "errors": []
}
```

#### context.material_dispute

Record a specific claim or section and the reason it needs correction; keep the Material visible.

```json
{
  "name": "material_dispute",
  "operation": "material_dispute",
  "description": "Record a specific claim or section and the reason it needs correction; keep the Material visible.",
  "input_schema": {
    "type": "object",
    "required": [
      "material_id",
      "claim",
      "reason"
    ],
    "properties": {
      "material_id": {
        "type": "string"
      },
      "reason": {
        "type": "string"
      },
      "claim": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "context-write",
  "help": {
    "when": "Record a specific claim or section and the reason it needs correction; keep the Material visible.",
    "ref": "service://context/material_dispute",
    "text": "Purpose: Versioned shared Materials and provenance.\nUse when: Record a specific claim or section and the reason it needs correction; keep the Material visible.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/material_dispute",
  "errors": []
}
```

#### context.material_supersede

Replace an entire Material with a complete successor using its observed relation_version.

```json
{
  "name": "material_supersede",
  "operation": "material_supersede",
  "description": "Replace an entire Material with a complete successor using its observed relation_version.",
  "input_schema": {
    "type": "object",
    "required": [
      "material_id",
      "replacement_material_id",
      "expected_version",
      "reason"
    ],
    "properties": {
      "material_id": {
        "type": "string"
      },
      "reason": {
        "type": "string"
      },
      "replacement_material_id": {
        "type": "string"
      },
      "expected_version": {
        "type": "integer",
        "minimum": 0
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "context-write",
  "help": {
    "when": "Replace an entire Material with a complete successor using its observed relation_version.",
    "ref": "service://context/material_supersede",
    "text": "Purpose: Versioned shared Materials and provenance.\nUse when: Replace an entire Material with a complete successor using its observed relation_version.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/material_supersede",
  "errors": []
}
```

#### context.material_unsupersede

Revoke only the matching successor using the observed relation_version and a reason; preserve all history.

```json
{
  "name": "material_unsupersede",
  "operation": "material_unsupersede",
  "description": "Revoke only the matching successor using the observed relation_version and a reason; preserve all history.",
  "input_schema": {
    "type": "object",
    "required": [
      "material_id",
      "replacement_material_id",
      "expected_version",
      "reason"
    ],
    "properties": {
      "material_id": {
        "type": "string"
      },
      "reason": {
        "type": "string"
      },
      "replacement_material_id": {
        "type": "string"
      },
      "expected_version": {
        "type": "integer",
        "minimum": 0
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "context-write",
  "help": {
    "when": "Revoke only the matching successor using the observed relation_version and a reason; preserve all history.",
    "ref": "service://context/material_unsupersede",
    "text": "Purpose: Versioned shared Materials and provenance.\nUse when: Revoke only the matching successor using the observed relation_version and a reason; preserve all history.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/material_unsupersede",
  "errors": []
}
```

#### context.context_search_materials

Search immutable Material summaries by keyword, Task, producer, or Mission. Follow continuation cursors and read exact IDs for full content.

```json
{
  "name": "context_search_materials",
  "operation": "context_search_materials",
  "description": "Search immutable Material summaries by keyword, Task, producer, or Mission. Follow continuation cursors and read exact IDs for full content.",
  "input_schema": {
    "type": "object",
    "properties": {
      "mission_id": {
        "type": "string"
      },
      "query": {
        "type": "string"
      },
      "task_id": {
        "type": "string"
      },
      "producer_task_id": {
        "type": "string"
      },
      "producer_execution_id": {
        "type": "string"
      },
      "include_history": {
        "type": "boolean"
      },
      "relation_kind": {
        "type": "string",
        "enum": [
          "supersede",
          "dispute"
        ]
      },
      "related_material_id": {
        "type": "string"
      },
      "limit": {
        "type": "integer",
        "minimum": 1,
        "maximum": 100
      },
      "cursor": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "context-read",
  "help": {
    "when": "Search immutable Material summaries by keyword, Task, producer, or Mission. Follow continuation cursors and read exact IDs for full content.",
    "ref": "service://context/context_search_materials",
    "text": "Purpose: Versioned shared Materials and provenance.\nUse when: Search immutable Material summaries by keyword, Task, producer, or Mission. Follow continuation cursors and read exact IDs for full content.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/context_search_materials",
  "errors": []
}
```

#### context.context_get_material

Read one immutable Material and its producer Task/Execution provenance.

```json
{
  "name": "context_get_material",
  "operation": "context_get_material",
  "description": "Read one immutable Material and its producer Task/Execution provenance.",
  "input_schema": {
    "type": "object",
    "required": [
      "material_id"
    ],
    "properties": {
      "material_id": {
        "type": "string"
      },
      "attachment_name": {
        "type": "string"
      },
      "usage_limit": {
        "type": "integer",
        "minimum": 1,
        "maximum": 100
      },
      "usage_cursor": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "context-read",
  "help": {
    "when": "Read one immutable Material and its producer Task/Execution provenance.",
    "ref": "service://context/context_get_material",
    "text": "Purpose: Versioned shared Materials and provenance.\nUse when: Read one immutable Material and its producer Task/Execution provenance.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/context_get_material",
  "errors": []
}
```

#### context.context_publish_material

Publish immutable research content and optional attachments with current Task/Execution provenance. Explain evidence in the body where applicable.

```json
{
  "name": "context_publish_material",
  "operation": "context_publish_material",
  "description": "Publish immutable research content and optional attachments with current Task/Execution provenance. Explain evidence in the body where applicable.",
  "input_schema": {
    "type": "object",
    "required": [
      "content"
    ],
    "properties": {
      "content": {},
      "title": {
        "type": "string",
        "maxLength": 120
      },
      "summary": {
        "type": "string",
        "maxLength": 500
      },
      "media_type": {
        "type": "string"
      },
      "receiving_task_id": {
        "type": "string"
      },
      "used_material_ids": {
        "type": "array",
        "maxItems": 100,
        "items": {
          "type": "string"
        }
      },
      "attachments": {
        "type": "array",
        "maxItems": 16,
        "items": {
          "type": "object",
          "required": [
            "name"
          ],
          "properties": {
            "name": {
              "type": "string"
            },
            "media_type": {
              "type": "string"
            },
            "content_base64": {
              "type": "string"
            },
            "content_hash": {
              "type": "string"
            },
            "source": {
              "type": "object",
              "required": [
                "material_id",
                "attachment_name"
              ],
              "properties": {
                "material_id": {
                  "type": "string"
                },
                "attachment_name": {
                  "type": "string"
                }
              },
              "additionalProperties": false
            }
          },
          "additionalProperties": false
        }
      },
      "supersedes": {
        "type": "string"
      },
      "expected_version": {
        "type": "integer",
        "minimum": 0
      },
      "supersede_reason": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "context-write",
  "help": {
    "when": "Publish immutable research content and optional attachments with current Task/Execution provenance. Explain evidence in the body where applicable.",
    "ref": "service://context/context_publish_material",
    "text": "Purpose: Versioned shared Materials and provenance.\nUse when: Publish immutable research content and optional attachments with current Task/Execution provenance. Explain evidence in the body where applicable.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/context_publish_material",
  "errors": []
}
```

### Judge Service: 2 registered capabilities

Exact normalized built-in manifest metadata:

```json
{
  "manifest_version": "1",
  "service_id": "judge",
  "id": "judge",
  "title": "Judge Service",
  "purpose": "Workspace source checking and structured CheckResults.",
  "provider_version": "builtin-1",
  "contract_version": "1",
  "endpoint": {
    "transport": "in-process"
  },
  "metadata": {},
  "health": {
    "path": "/healthz"
  },
  "readiness": {
    "path": "/readyz"
  },
  "manifest_hash": "21ea5bda4e91d3c46e7221d5d617ac9a3653d7ffefa0614e08c496903d81bafd"
}
```

#### judge.judge_workspace_check

Build a fixed public Lean Workspace revision when project checking is configured. An optional path identifies a checked delivery file. Legacy single-file checkers require a path.

```json
{
  "name": "judge_workspace_check",
  "operation": "workspace_check",
  "description": "Build a fixed public Lean Workspace revision when project checking is configured. An optional path identifies a checked delivery file. Legacy single-file checkers require a path.",
  "input_schema": {
    "type": "object",
    "required": [
      "revision"
    ],
    "properties": {
      "workspace_id": {
        "type": "string",
        "minLength": 1
      },
      "revision": {
        "type": "string",
        "pattern": "^\\d+\\.\\d+$"
      },
      "path": {
        "type": "string",
        "minLength": 1
      },
      "check_mode": {
        "type": "string",
        "enum": [
          "lean-project",
          "lean-module"
        ]
      },
      "request_key": {
        "type": "string",
        "minLength": 1
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "write",
  "idempotent": false,
  "context": [
    "task",
    "execution"
  ],
  "requires_binding": false,
  "scope": "execution-write",
  "help": {
    "when": "Build a fixed public Lean Workspace revision when project checking is configured. An optional path identifies a checked delivery file. Legacy single-file checkers require a path.",
    "ref": "service://judge/workspace_check",
    "text": "Purpose: Workspace source checking and structured CheckResults.\nUse when: Build a fixed public Lean Workspace revision when project checking is configured. An optional path identifies a checked delivery file. Legacy single-file checkers require a path.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/workspace_check",
  "errors": []
}
```

#### judge.judge_get_check_result

Read a Judge CheckResult, checker process status, result class, retryability, and diagnostic feedback.

```json
{
  "name": "judge_get_check_result",
  "operation": "get_check_result",
  "description": "Read a Judge CheckResult, checker process status, result class, retryability, and diagnostic feedback.",
  "input_schema": {
    "type": "object",
    "properties": {
      "check_result_id": {
        "type": "string"
      },
      "request_key": {
        "type": "string"
      }
    },
    "additionalProperties": false
  },
  "output_schema": {
    "type": [
      "object",
      "array",
      "string",
      "number",
      "boolean",
      "null"
    ]
  },
  "audience": [
    "bound",
    "recovery"
  ],
  "side_effect": "read",
  "idempotent": true,
  "context": [],
  "requires_binding": false,
  "scope": "execution-read",
  "help": {
    "when": "Read a Judge CheckResult, checker process status, result class, retryability, and diagnostic feedback.",
    "ref": "service://judge/get_check_result",
    "text": "Purpose: Workspace source checking and structured CheckResults.\nUse when: Read a Judge CheckResult, checker process status, result class, retryability, and diagnostic feedback.\nInputs follow the registered schema. The response is the adapter's structured JSON result. Errors are authoritative and must be handled or retried only as documented by the returned error code."
  },
  "method": "POST",
  "path": "/v1/get_check_result",
  "errors": []
}
```

### Optional Mathlib Search manifest

Exact repository bundle declaration. Loading the bundle additionally binds its documentation hashes into the normalized manifest; deployment endpoint overrides change the manifest hash. The implementation also returns `duration_ms` and, after fallback, `fallback`/`upstream_error_code`; these are not listed in this declaration's closed output schema.

```json
{
  "id": "mathlib-search",
  "title": "Mathlib Search",
  "purpose": "Search Lean and Mathlib declarations before selecting a proof or API route.",
  "provider_version": "1.0.0",
  "contract_version": "1",
  "endpoint": { "transport": "in-process" },
  "documentation": {
    "skill": "SKILL.md",
    "references": ["references/loogle.md"]
  },
  "secret_refs": {
    "token": "env:ANYSWARM_MATHLIB_SEARCH_TOKEN"
  },
  "metadata": {
    "backend": "loogle-compatible"
  },
  "capabilities": [
    {
      "name": "mathlib_search",
      "operation": "mathlib_search",
      "description": "Search Mathlib declarations by Lean type, name, or query text.",
      "audience": ["bound", "recovery"],
      "side_effect": "read",
      "idempotent": true,
      "context": ["task", "execution"],
      "requires_binding": true,
      "help": {
        "when": "Use before proposing a proof or API research Task; search by a declaration name or Lean type pattern and verify the result in the locked project.",
        "ref": "service://mathlib-search/skill"
      },
      "input_schema": {
        "type": "object",
        "properties": {
          "query": { "type": "string", "minLength": 1, "maxLength": 2000 },
          "module": { "type": "string", "minLength": 1, "maxLength": 200 },
          "path": { "type": "string", "minLength": 1, "maxLength": 1000 },
          "max_results": { "type": "integer", "minimum": 1, "maximum": 50 }
        },
        "required": ["query"],
        "additionalProperties": false
      },
      "output_schema": {
        "type": "object",
        "properties": {
          "query": { "type": "string" },
          "results": { "type": "array" },
          "result_count": { "type": "integer", "minimum": 0 },
          "truncated": { "type": "boolean" },
          "backend": { "type": "string" },
          "mathlib_revision": { "type": ["string", "null"] },
          "lean_version": { "type": ["string", "null"] }
        },
        "additionalProperties": false
      },
      "path": "/v1/mathlib_search",
      "errors": [
        { "code": "INVALID_CONTRACT", "retryable": false },
        { "code": "SERVICE_TIMEOUT", "retryable": true },
        { "code": "SERVICE_UNAVAILABLE", "retryable": true }
      ]
    }
  ]
}
```

### Internal catalog entries

This section records catalog declarations used by trusted service composition but not exposed as Agent operations. It is not an authorization list for the Agent.

#### Catalog task.task_create / task_create

```json
{
  "name": "task_create",
  "service": "task",
  "operation": "task_create",
  "version": "1.0",
  "description": "Propose one independently useful responsibility with a short summary, Mission gap, output, completion conditions and explicit high/medium/low priority. Agent proposals require explicit Harness registration and current Mission authority. Optional base_revision pins input; otherwise take uses main.",
  "scope": "task-write",
  "side_effect": true,
  "parameters": {
    "type": "object",
    "required": [
      "summary",
      "gap",
      "expected_output",
      "acceptance_conditions",
      "priority"
    ],
    "properties": {
      "mission_id": {
        "type": "string"
      },
      "summary": {
        "type": "string",
        "minLength": 1,
        "maxLength": 240
      },
      "gap": {
        "type": "string",
        "minLength": 1,
        "maxLength": 4000
      },
      "expected_output": {
        "type": "string",
        "minLength": 1,
        "maxLength": 4000
      },
      "acceptance_conditions": {
        "oneOf": [
          {
            "type": "array",
            "minItems": 1
          },
          {
            "type": "object",
            "minProperties": 1
          }
        ]
      },
      "priority": {
        "oneOf": [
          {
            "type": "string",
            "enum": [
              "high",
              "medium",
              "low"
            ]
          },
          {
            "type": "integer",
            "minimum": 0,
            "maximum": 2
          }
        ]
      },
      "depends_on": {
        "type": "array",
        "items": {
          "type": "string"
        }
      },
      "input_material_refs": {
        "type": "array",
        "items": {
          "type": "string",
          "minLength": 1
        },
        "maxItems": 100
      },
      "workspace": {
        "type": "object",
        "description": "Compatibility input. If both workspace.revision and base_revision are supplied, they must match."
      },
      "base_revision": {
        "type": "string",
        "pattern": "^[0-9]+[.][0-9]+$"
      },
      "task_instructions": {
        "type": "string"
      },
      "goal": {
        "type": "string"
      },
      "required_capabilities": {
        "type": "array",
        "items": {
          "type": "string",
          "minLength": 1
        }
      },
      "completion_contract": {
        "type": "object"
      },
      "responsibility_key": {
        "type": "string",
        "minLength": 1,
        "maxLength": 256
      },
      "timebox_ms": {
        "type": "integer",
        "minimum": 1
      }
    },
    "additionalProperties": false
  }
}
```

#### Catalog workspace.workspace_get / get_workspace

```json
{
  "name": "workspace_get",
  "service": "workspace",
  "operation": "get_workspace",
  "version": "1.0",
  "description": "Read the current Workspace materialization and revision.",
  "scope": "execution-read",
  "side_effect": false,
  "parameters": {
    "type": "object",
    "additionalProperties": false
  }
}
```

#### Catalog workspace.workspace_revisions / list_workspace_revisions

```json
{
  "name": "workspace_revisions",
  "service": "workspace",
  "operation": "list_workspace_revisions",
  "version": "1.0",
  "description": "List Workspace revisions available to the current Execution.",
  "scope": "execution-read",
  "side_effect": false,
  "parameters": {
    "type": "object",
    "additionalProperties": false
  }
}
```

#### Catalog workspace.workspace_list_files / list_workspace_files

```json
{
  "name": "workspace_list_files",
  "service": "workspace",
  "operation": "list_workspace_files",
  "version": "1.0",
  "description": "List project files in the current Workspace. Runtime metadata is excluded.",
  "scope": "execution-read",
  "side_effect": false,
  "parameters": {
    "type": "object",
    "properties": {
      "path": {
        "type": "string"
      }
    },
    "additionalProperties": false
  }
}
```

#### Catalog workspace.workspace_read_file / read_workspace_file

```json
{
  "name": "workspace_read_file",
  "service": "workspace",
  "operation": "read_workspace_file",
  "version": "1.0",
  "description": "Read a text file from the current Workspace.",
  "scope": "execution-read",
  "side_effect": false,
  "parameters": {
    "type": "object",
    "required": [
      "path"
    ],
    "properties": {
      "path": {
        "type": "string"
      },
      "max_bytes": {
        "type": "integer",
        "minimum": 1,
        "maximum": 10000000
      }
    },
    "additionalProperties": false
  }
}
```

#### Catalog workspace.workspace_write_file / write_workspace_file

```json
{
  "name": "workspace_write_file",
  "service": "workspace",
  "operation": "write_workspace_file",
  "version": "1.0",
  "description": "Create or replace one project file in the current Workspace and save an auditable revision.",
  "scope": "execution-write",
  "side_effect": true,
  "parameters": {
    "type": "object",
    "required": [
      "path",
      "content"
    ],
    "properties": {
      "path": {
        "type": "string"
      },
      "content": {
        "type": "string"
      },
      "expected_revision": {
        "type": "integer",
        "minimum": 1
      }
    },
    "additionalProperties": false
  }
}
```

#### Catalog workspace.workspace_diff / workspace_diff

```json
{
  "name": "workspace_diff",
  "service": "workspace",
  "operation": "workspace_diff",
  "version": "1.0",
  "description": "Show file hash changes between two Workspace revisions.",
  "scope": "execution-read",
  "side_effect": false,
  "parameters": {
    "type": "object",
    "properties": {
      "from_revision": {
        "type": "integer",
        "minimum": 1
      },
      "to_revision": {
        "type": "integer",
        "minimum": 1
      }
    },
    "additionalProperties": false
  }
}
```

### Exact shared error-code vocabulary

```json
{
  "CONFLICT": "CONFLICT",
  "FENCED": "FENCED",
  "INVALID_CONTRACT": "INVALID_CONTRACT",
  "NOT_ALLOWED": "NOT_ALLOWED",
  "PROCESS_EXITED": "PROCESS_EXITED",
  "RPC_ERROR": "RPC_ERROR",
  "START_FAILED": "START_FAILED",
  "AGENT_STARTUP_CONTRACT": "AGENT_STARTUP_CONTRACT",
  "WORKSPACE_BUSY": "WORKSPACE_BUSY",
  "WORKSPACE_RECONCILIATION_REQUIRED": "WORKSPACE_RECONCILIATION_REQUIRED",
  "WORKSPACE_REQUEST_ABORTED": "WORKSPACE_REQUEST_ABORTED",
  "WORKSPACE_RESULT_UNKNOWN": "WORKSPACE_RESULT_UNKNOWN",
  "MAIN_MOVED": "MAIN_MOVED",
  "MISSION_SUBMITTING": "MISSION_SUBMITTING",
  "CHECKER_UNAVAILABLE": "CHECKER_UNAVAILABLE",
  "BRANCH_TASK_CANNOT_CREATE_BRANCH": "BRANCH_TASK_CANNOT_CREATE_BRANCH",
  "STALE_VERSION": "STALE_VERSION",
  "BACKPRESSURE_ROOT_UNFINISHED_LIMIT": "BACKPRESSURE_ROOT_UNFINISHED_LIMIT",
  "BACKPRESSURE_ROOT_OPEN_LIMIT": "BACKPRESSURE_ROOT_OPEN_LIMIT",
  "BACKPRESSURE_EXECUTION_CHILD_LIMIT": "BACKPRESSURE_EXECUTION_CHILD_LIMIT",
  "BACKPRESSURE_TURN_MUTATION_LIMIT": "BACKPRESSURE_TURN_MUTATION_LIMIT",
  "FAIRNESS_REQUIRED": "FAIRNESS_REQUIRED",
  "DUPLICATE_RESPONSIBILITY": "DUPLICATE_RESPONSIBILITY",
  "INVALID_TASK_CONTRACT": "INVALID_TASK_CONTRACT",
  "SELECTION_INVALID": "SELECTION_INVALID",
  "CLAIM_INVALID": "CLAIM_INVALID",
  "RUNTIME_HANDOFF_REQUIRED": "RUNTIME_HANDOFF_REQUIRED",
  "SERVICE_MANIFEST_INVALID": "SERVICE_MANIFEST_INVALID",
  "SERVICE_ALREADY_REGISTERED": "SERVICE_ALREADY_REGISTERED",
  "SERVICE_NOT_FOUND": "SERVICE_NOT_FOUND",
  "SERVICE_CAPABILITY_NOT_FOUND": "SERVICE_CAPABILITY_NOT_FOUND",
  "SERVICE_CAPABILITY_NOT_ALLOWED": "SERVICE_CAPABILITY_NOT_ALLOWED",
  "SERVICE_UNAVAILABLE": "SERVICE_UNAVAILABLE",
  "SERVICE_NOT_READY": "SERVICE_NOT_READY",
  "SERVICE_VERSION_MISMATCH": "SERVICE_VERSION_MISMATCH",
  "SERVICE_TIMEOUT": "SERVICE_TIMEOUT"
}
```

### Core public declarations

These are the package entrypoint declarations and the declarations they reference. [Swarm Programs](30-swarm-program.md) and [Core Runtime](15-core-runtime.md) describe the executable contracts and limits.

#### dist/src/contracts/sdk.d.ts

```ts
export type Json = null | boolean | number | string | readonly Json[] | {
    readonly [key: string]: Json;
};
export type Ref<K extends string> = Readonly<{
    kind: K;
    id: string;
    run: string;
    generation: number;
}>;
export type Agent = Ref<'agent'>;
export type Medium = Ref<'medium'>;
export type Activation = Ref<'activation'>;
export type Sub = Ref<'subscription'>;
export type RunRef = Ref<'run'>;
export type Target = Agent | Medium | Activation | Sub | RunRef;
export type Request = {
    requestId: string;
};
export type Cursor = string & {
    readonly _cursor: unique symbol;
};
export type ObservationCursor = string & {
    readonly _observation: unique symbol;
};
export type StartAt = 'beginning' | 'now' | Cursor;
export interface Topic {
    medium: Medium;
    topic: string;
}
export type Grant = {
    topic: string;
    ops: readonly string[];
};
export type CommandFailure = {
    code: 'DENIED' | 'CONFLICT' | 'FULL' | 'CLOSING' | 'UNSUPPORTED' | 'GAP' | 'UNKNOWN' | 'INVALID' | 'EXPIRED' | 'UNAVAILABLE';
    requestId?: string;
    operationId?: string;
    retryable: boolean;
};
export interface Status {
    operationId: string;
    state: 'pending' | 'confirmed' | 'rejected' | 'unknown';
    receiptRef?: string;
    target?: Target;
    effect?: 'committed' | 'not_committed' | 'unknown' | 'unverified';
    version?: string;
}
export type Lookup = {
    operationId: string;
} | {
    requestId: string;
};
export interface Change {
    id: string;
    data: Json;
    cursor: Cursor;
}
export interface Page {
    items: readonly Change[];
    through: Cursor;
    hasMore: boolean;
    proof: string;
}
export interface Wake {
    subscription: Sub;
    source: Topic;
    after: Cursor;
    through: Cursor;
}
export type Cause = {
    kind: 'start' | 'input';
    value: Json;
} | {
    kind: 'change';
    wake: Wake;
};
export type Snapshot = {
    target: Target;
    cursor: ObservationCursor;
    state: Json;
    coverage: 'complete' | 'partial';
};
export type Fact = {
    id: string;
    cursor: ObservationCursor;
    runId: string;
    source: string;
    epoch: number;
    seq: number;
    kind: string;
    at: string;
    subject?: Target;
    actorId?: string;
    operationId?: string;
    attemptId?: string;
    causes: readonly string[];
    data: Json;
};
export interface ReadSide {
    snapshot(target?: Target): Promise<Snapshot>;
    watch(target: Target, opts: {
        after: ObservationCursor;
        signal?: AbortSignal;
    }): AsyncIterable<Fact>;
}
export interface Work {
    readTopic(source: Topic, opts: {
        after: StartAt;
        limit: number;
    }, req: Request): Promise<Pick<Page, 'items' | 'through' | 'hasMore'>>;
    invoke(m: Medium, op: string, data: Json, req: Request): Promise<{
        value: Json;
        operationId: string;
        effect: 'committed' | 'unverified' | 'none';
        version?: string;
    }>;
    lookup(key: Lookup): Promise<Status>;
}
export interface SafetyEnvelope {
    maxMembers: number;
    maxActivations: number;
    maxConcurrent: number;
    maxQueue: number;
    maxSubscriptions: number;
    maxRedeliveries: number;
    deadlineMs: number;
    turnMs: number;
}
export type Requirement = 'orderedChanges' | 'conditionalWrite' | 'atomicReceipt' | 'commitFence' | 'boundedStop' | 'managedEgress' | 'isolatedWrites';
export type MediumSpec = {
    adapter: string;
    ownership: 'owned' | 'attached';
    config: Json;
    requires?: readonly Requirement[];
};
export type SpawnSpec = {
    name: string;
    profile: string;
    requires?: readonly Requirement[];
};
export type Subscription = {
    source: Topic;
    after: StartAt;
};
export type StopReceipt = {
    operationId: string;
    status: 'confirmed' | 'pending';
    execution: 'stopped' | 'unknown' | 'na';
    remaining: readonly string[];
};
export type Binding = {
    version: number;
    effective: readonly Grant[];
};
export interface Delegation {
    name: string;
    issuer: Agent;
    profile: string;
    maxChildren: number;
    childGrants: readonly {
        name: string;
        medium: Medium;
        grants: readonly Grant[];
    }[];
    allowInitialStart: boolean;
}
export interface Controls extends ReadSide, Work {
    readonly run: RunRef;
    spawn(spec: SpawnSpec, req: Request): Promise<Agent>;
    bind(a: Agent, m: Medium, grants: readonly Grant[], req: Request & {
        ifVersion: number;
    }): Promise<Binding>;
    activate(a: Agent, input: Json, req: Request): Promise<Activation>;
    wakeOn(a: Agent, spec: Subscription, req: Request): Promise<Sub>;
    stop(t: Exclude<Target, RunRef>, req: Request): Promise<StopReceipt>;
}
export interface Setup extends Controls {
    mount(name: string, spec: MediumSpec, req: Request): Promise<Medium>;
    delegate(rule: Delegation, req: Request): Promise<void>;
    finishOn(source: Topic, req: Request): Promise<void>;
}
export interface Controller extends Controls {
    readonly signal: AbortSignal;
    finish(result: Json, req: Request): Promise<void>;
}
export type Program<I extends Json> = {
    name: string;
    setup(env: Setup, input: I): Promise<void>;
    controller?(env: Controller, input: I): Promise<void>;
};
export interface AgentPort extends Work {
    bindings(): Promise<readonly {
        name: string;
        medium: Medium;
        grants: readonly Grant[];
    }[]>;
    readonly self: Agent;
    readonly cause: Cause;
    readonly activation: Activation;
    changes(w: Wake, opts: {
        limit: number;
    }): Promise<Page>;
    ack(s: Sub, proof: string, req: Request): Promise<void>;
    wakeOnSelf(spec: Subscription, req: Request): Promise<Sub>;
    spawn(rule: string, req: Request): Promise<Agent>;
    bind(child: Agent, rule: string, preset: string, req: Request & {
        ifVersion: number;
    }): Promise<Binding>;
    startChild(child: Agent, rule: string, req: Request): Promise<Activation>;
}
export interface Plan {
    ok: boolean;
    unsupported: readonly string[];
    effective: Json;
    blindSpots: readonly string[];
}
export type Report = {
    runId: string;
    outcome: 'completed' | 'cancelled' | 'expired' | 'failed';
    result: Json;
    execution: 'stopped' | 'unknown';
    resources: 'released' | 'retained' | 'pending';
    artifacts: 'published' | 'incomplete' | 'na';
    evidence: 'complete' | 'partial';
    unresolved: readonly string[];
    usage: Json;
};
export interface Handle extends ReadSide {
    readonly run: RunRef;
    input(target: Agent, value: Json, req: Request): Promise<Activation>;
    stop(req: Request): Promise<StopReceipt>;
    result(): Promise<Report>;
    lookup(key: Lookup): Promise<Status>;
    reconcile(req: Request): Promise<Report>;
    exportRecord(): Promise<Uint8Array>;
}
export type Recovery = Pick<Handle, 'run' | 'lookup' | 'reconcile' | 'exportRecord'>;
export type RecoveryResult = {
    kind: 'resumed';
    handle: Handle;
    epoch: number;
} | {
    kind: 'terminal';
    report: Report;
} | {
    kind: 'pending';
    unresolved: readonly string[];
};
export interface Host {
    /** Explicitly acquire an interrupted durable Run. Never calls setup again. */
    recover(run: RunRef, request: Request): Promise<RecoveryResult>;
    reopenForReview(run: RunRef): Promise<Recovery>;
    plan<I extends Json>(p: Program<I>, input: I, limits: SafetyEnvelope): Promise<Plan>;
    start<I extends Json>(p: Program<I>, input: I, limits: SafetyEnvelope, req: Request): Promise<Handle>;
}
export interface RecordReader {
    report(): Report;
    history(filter?: {
        kind?: string;
        actorId?: string;
        operationId?: string;
    }): Iterable<Fact>;
    verify(): {
        verdict: 'consistent' | 'violated' | 'inconclusive';
        gaps: readonly string[];
    };
}
```

#### dist/src/contracts/ports.d.ts

```ts
import type { Agent, AgentPort, Activation, Cause, Medium, Json, Request, Requirement, Status, Cursor } from './sdk.js';
export interface Action {
    medium: Medium;
    subject: string;
    generation: number;
    grantVersion: number;
    operationId: string;
    attemptId: string;
    op: string;
    input: Json;
    signal: AbortSignal;
}
export type ChangeRef = {
    topic: string;
    cursor: Cursor;
    changeId: string;
};
export type Effect = {
    value: Json;
    effect: 'none' | 'committed' | 'unverified';
    version?: string;
};
export interface ManagedWrite {
    checkAuthorityAtCommit(): void;
    get(key: string): Json | undefined;
    put(key: string, value: Json): void;
    append(topic: string, value: Json): ChangeRef;
}
export interface ManagedDefinition {
    manifest: Readonly<Record<string, {
        effect: 'read' | 'write';
        topic: string;
    }>>;
    run(tx: ManagedWrite, command: Action): Json;
}
export interface AttachedMedium {
    manifest: Readonly<Record<string, {
        effect: 'read' | 'write';
        topic: string;
    }>>;
    capabilities: readonly Requirement[];
    invoke(c: Action): Promise<Effect>;
    resolve?(operationId: string): Promise<Status>;
    disconnect(): Promise<void>;
}
export type Lease = {
    provider: string;
    deployment: string;
    resourceKey: string;
    generation: number;
};
export interface Provider {
    readonly deployment?: string;
    /** A process-local provider owns no resource that survives the process. */
    readonly processLocal?: true;
    /** A durable provider must prove no writer of this exact lease remains. */
    stopWriters?(agent: Agent, lease: Lease): Promise<'stopped' | 'unknown'>;
    capabilities: readonly Requirement[];
    allocate(a: Agent, req: Request, signal: AbortSignal): Promise<Lease>;
    find(a: Agent, req: Request): Promise<readonly Lease[] | 'unknown'>;
    release(l: Lease, req: Request): Promise<'released' | 'unknown'>;
}
export interface Executor {
    /** This adapter has side effects that cannot be fenced across a process exit. */
    readonly nonRecoverable?: true;
    /** Only for trusted in-process work without surviving writers. */
    readonly processLocal?: true;
    open(a: Agent, l: Lease): Promise<{
        instance: string;
        capabilities: readonly Requirement[];
    }>;
    dispatch(x: Activation, a: Agent, cause: Cause, port: AgentPort, signal: AbortSignal, onSettled?: (status: 'settled' | 'failed') => void): Promise<'accepted' | 'rejected' | 'unknown'>;
    status(x: Activation): Promise<'busy' | 'settled' | 'failed' | 'unknown'>;
    interrupt(x: Activation, req: Request): Promise<'stopped' | 'unknown' | 'unsupported'>;
    stop(a: Agent, req: Request): Promise<'stopped' | 'unknown'>;
}
export interface ArtifactSink {
    freeze(lease: Lease, req: Request): Promise<{
        snapshotId: string;
    } | 'unknown'>;
    publish(snapshotId: string, req: Request): Promise<{
        ref: string;
        digest: string;
    } | 'unknown'>;
}
```

#### dist/src/build/index.d.ts

```ts
import type { Json, Program } from '../contracts/sdk.js';
export type * from '../contracts/sdk.js';
/** Define once. Only Host.start may run setup, after registering ownership. */
export declare function defineSwarm<I extends Json>(program: Program<I>): Program<I>;
```

#### dist/src/run/index.d.ts

```ts
import type { Host } from '../contracts/sdk.js';
import type { HostOptions } from './options.js';
export { readOnly } from '../analysis/recorder.js';
export type * from '../contracts/sdk.js';
export type * from './options.js';
/** One host is one trusted deployment and operator namespace. All limits are per Run. */
export declare function createHost(options: HostOptions): Host;
```

#### dist/src/run/options.d.ts

```ts
import type { Grant, Requirement } from '../contracts/sdk.js';
import type { AttachedMedium, ManagedDefinition, Executor, Provider, ArtifactSink } from '../contracts/ports.js';
export interface Profile {
    provider: Provider;
    executor: Executor;
    /** Only explicitly enabled profiles may be created by an Agent. */
    delegable?: boolean;
    externalInput?: boolean;
    /** Logical Medium names, independent of deployment-specific addresses. */
    ceiling?: Readonly<Record<string, readonly Grant[]>>;
    requires?: readonly Requirement[];
    artifacts?: ArtifactSink;
}
export interface HostOptions {
    profiles: Readonly<Record<string, Profile>>;
    managed?: Record<string, ManagedDefinition>;
    attached?: Record<string, () => AttachedMedium>;
    /** Private directory for on-disk receipts and review records. Omit for in-memory runs. */
    directory?: string;
    /** Opt into same-host continuation for a versioned autonomous Program with fixed topology. */
    durable?: boolean;
    version?: string;
    cleanupMs?: number;
    retention?: number;
    reconcileMs?: number;
    window?: number;
}
```

#### dist/src/gateway/index.d.ts

```ts
import type { AgentPort, Json, Request } from '../contracts/sdk.js';
import type { Executor } from '../contracts/ports.js';
import { type Route } from './transport.js';
export type { Route, Resolution } from './transport.js';
export interface GatewayOptions {
    routes: Readonly<Record<string, Route>>;
    maxConcurrent: number;
    maxConcurrentPerRun: number;
    maxQueued: number;
    maxQueuedPerRun: number;
    maxUnits: number;
    maxUnitsPerRun: number;
    /** Lifetime bound on unique admitted requests, including cancelled ones. */
    maxOperations: number;
    /** End-to-end request deadline including any queue wait. */
    timeoutMs: number;
    /** Per request and per response. Default 256 KiB. */
    maxBytes?: number;
    /** Number of observations retained for polling. Default 1,024. */
    window?: number;
}
export interface ModelResult {
    operationId: string;
    value: Json;
    units: number | null;
}
export interface ModelClient {
    request(alias: string, body: Readonly<Record<string, Json>>, request: Request): Promise<ModelResult>;
}
export type ModelScript = (port: AgentPort, model: ModelClient, signal: AbortSignal) => unknown;
export type GatewayCode = 'INVALID' | 'DENIED' | 'CLOSED' | 'CONFLICT' | 'FULL' | 'BUDGET' | 'CANCELLED' | 'EXPIRED' | 'UNKNOWN' | 'RECORDED';
export type ModelFailure = Error & {
    code: GatewayCode;
    operationId?: string;
};
export type OperationState = 'queued' | 'running' | 'unknown' | 'cancelled' | 'rejected' | 'unmetered' | 'settled' | 'notStarted';
export interface GatewayEvent {
    seq: number;
    operationId: string;
    runId: string;
    agentId: string;
    activationId: string;
    state: OperationState;
    /** Monotonic elapsed time within this deployment. */
    atMs: number;
    /** Measured usage. Null means no trustworthy measurement. */
    units: number | null;
    reserveUnits: number;
    reason?: GatewayCode;
}
export interface Usage {
    queued: number;
    running: number;
    unknown: number;
    peakHeld: number;
    dispatched: number;
    reservedUnits: number;
    chargedUnits: number;
    unmetered: number;
}
export interface GatewaySnapshot {
    cursor: number;
    closed: boolean;
    breached: boolean;
    operations: number;
    refused: number;
    totals: Usage;
    runs: readonly (Usage & {
        runId: string;
    })[];
    blindSpots: readonly string[];
}
export interface GatewayView {
    snapshot(): GatewaySnapshot;
    lookup(operationId: string): GatewayEvent | undefined;
    changes(after: number): {
        cursor: number;
        omitted: number;
        events: readonly GatewayEvent[];
    };
}
export interface ModelGateway {
    readonly view: GatewayView;
    /** Optional per-profile alias restriction. The deployment selects this list, never the tool payload. */
    executor(script: ModelScript, options?: {
        aliases: readonly string[];
    }): Executor;
    cancel(operationId: string): boolean;
    reconcile(operationId: string): Promise<GatewayEvent>;
    close(): void;
}
/**
 * One explicit, trusted, in-process pool for all participating Hosts and aliases.
 * Only the pool has control methods. A script gets a scope tied to its actual turn.
 */
export declare function createModelGateway(options: GatewayOptions): ModelGateway;
```

#### dist/src/gateway/transport.d.ts

```ts
import type { Json } from '../contracts/sdk.js';
export interface Route {
    /** Fixed, trusted, synchronous JSON model endpoint. Cleartext is only for loopback tests. */
    url: string;
    model: string;
    token?: string;
    /** Trusted upper bound in total tokens per request, including input and hidden work. */
    reserveUnits: number;
    /** Optional independent provider lookup. Never resubmit the model call. */
    resolve?: (operationId: string, signal: AbortSignal) => Promise<Resolution>;
}
export type Resolution = {
    operationId: string;
    state: 'finished';
    units: number | null;
} | {
    operationId: string;
    state: 'notStarted' | 'unknown';
};
export declare function copyRoute(input: Route): Readonly<Route>;
export declare function encode(route: Route, input: Readonly<Record<string, Json>>, limit: number): string;
/** A transport error never proves that the server did not start work. */
export declare function send(route: Route, body: string, operationId: string, signal: AbortSignal, limit: number): Promise<{
    value: Json;
    units: number | null;
}>;
```

#### dist/src/process/index.d.ts

```ts
import type { Executor } from '../contracts/ports.js';
import { type DirectoryOptions } from './store.js';
export { directoryProvider, type DirectoryOptions, type DirectoryProvider } from './store.js';
type Options = DirectoryOptions & {
    /** Time between a graceful stop request and escalation for any remaining children. */
    graceMs?: number;
    /** Upper bound on each stop observation. Lack of proof returns unknown. */
    stopMs?: number;
    /** Per-direction byte limit for stdin, stdout and stderr in one activation. */
    maxBytes?: number;
};
export interface ProcessOptions extends Options {
    command: string;
    args?: readonly string[];
    /** Explicit process environment, in addition to a standard PATH. Never inherited wholesale. */
    env?: Readonly<Record<string, string>>;
    maxCalls?: number;
}
export interface CodexOptions extends Options {
    /** Name of a currently bound Medium. Only append to this topic is possible. */
    medium: string;
    topic: string;
    binary?: string;
}
/** A trusted absolute command receives one JSON context line and can request one tool per line. */
export declare function processExecutor(options: ProcessOptions): Executor;
/** One read-only Codex CLI invocation per explicit string input. The CLI cannot choose the target. */
export declare function codexExecutor(options: CodexOptions): Executor;
```

#### dist/src/process/store.d.ts

```ts
import type { Lease, Provider } from '../contracts/ports.js';
import type { Agent } from '../contracts/sdk.js';
export declare const DIRECTORY_SCHEMA_SQL = "\nCREATE TABLE IF NOT EXISTS deployment (id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL);\nCREATE TABLE IF NOT EXISTS leases (\n  owner TEXT PRIMARY KEY, allocation TEXT NOT NULL, resource TEXT NOT NULL UNIQUE, generation INTEGER NOT NULL,\n  state TEXT NOT NULL, stamp TEXT, session TEXT, writer TEXT\n);\n";
export interface DirectoryOptions {
    /** Application-owned private root on local storage. Existing roots must have mode 0700. */
    root: string;
}
export interface DirectoryProvider extends Provider {
    readonly deployment: string;
    /** A recovery operator must already have established exclusive ownership of the Run. */
    stopWriters(a: Agent, lease: Lease): Promise<'stopped' | 'unknown'>;
    /** Private workspace for this lease, for a trusted host or an artifact sink only. */
    workspace(lease: Lease): string;
}
/** Each update takes the local SQLite writer lock. No lock spans provider or executor I/O. */
export declare class DirectoryStore {
    readonly root: string;
    readonly path: string;
    readonly deployment: string;
    private readonly identity;
    constructor({ root }: DirectoryOptions);
    private withStore;
    private key;
    private directory;
    private lease;
    private live;
    allocate(a: Agent, request: string): Lease;
    find(a: Agent, request: string): Lease[];
    workspace(lease: Lease): string;
    open(a: Agent, lease: Lease): `${string}-${string}-${string}-${string}-${string}`;
    reserve(lease: Lease, session: string, writer: string): string;
    cancelUnstarted(lease: Lease, session: string, writer: string): void;
    finished(lease: Lease, session: string): boolean;
    stop(a: Agent, lease: Lease, session?: string): void;
    release(lease: Lease): Promise<void>;
}
export declare function directoryProvider(options: DirectoryOptions): DirectoryProvider;
```

#### dist/src/analysis/index.d.ts

```ts
import type { RecordReader } from '../contracts/sdk.js';
export type { Fact, RecordReader, Report } from '../contracts/sdk.js';
export declare function openRecord(bytes: Uint8Array): RecordReader;
```

#### dist/src/adapters/index.d.ts

```ts
import type { AgentPort, Json } from '../contracts/sdk.js';
import type { Provider, Executor } from '../contracts/ports.js';
export type * from '../contracts/ports.js';
/** In-process fixtures run trusted code only. They provide no filesystem or network isolation. */
export declare function localProvider(): Provider;
export type Script = (port: AgentPort, signal: AbortSignal) => unknown;
export declare function scriptExecutor(script: Script): Executor;
/** One authenticated port per activation. An untrusted tool can only supply method and arguments. */
export declare function dispatchTool(port: AgentPort, json: string): Promise<Json>;
```

#### dist/src/core/runtime.d.ts

```ts
import type { CreateRuntimeOptions, RecoverRuntimeOptions, Runtime } from './types.js';
export declare function createRuntime(options: CreateRuntimeOptions): Promise<Runtime>;
export declare function recoverRuntime(options: RecoverRuntimeOptions): Promise<Runtime>;
```

#### dist/src/core/index.d.ts

```ts
export { defineSwarm } from '../build/index.js';
export { createHost, readOnly } from '../run/index.js';
export { openRecord } from '../analysis/index.js';
export type { Agent, AgentPort, Activation, Controller, Grant, Handle, Host, Medium, Program, ReadSide, RecordReader, Report, SafetyEnvelope, Setup, Topic, Wake } from '../contracts/sdk.js';
export type { HostOptions } from '../run/options.js';
export { createRuntime, recoverRuntime } from './runtime.js';
export type * from './session-types.js';
export { createHarnessSession } from '../harness/project-harness.js';
export type { Harness, HarnessContext, HarnessInput, HarnessInputHandler, HarnessInputPreparation, HarnessJson, HarnessStatusInfo, ProjectHarness, ProjectHarnessContext, ProjectHarnessResult, } from '../harness/project-harness.js';
export type { HarnessAgentHandler, HarnessAgentReceipt, HarnessAgentRegistration, HarnessAgents, HarnessAnswer, HarnessAnswerReceipt, HarnessCapability, HarnessDescriptor, HarnessEvent, HarnessInputDescriptor, HarnessInputReceipt, HarnessLifetime, HarnessOperation, HarnessPhase, HarnessQuestion, HarnessQuestionKind, HarnessQuestionRequest, HarnessQuestionSource, HarnessRequest, HarnessDispatchRequest, HarnessResult, HarnessSession, HarnessServices, HarnessSessionOptions, HarnessStartReceipt, HarnessState, HarnessStopReceipt, HarnessSubscriptionOptions, } from '../harness/harness-session-types.js';
export { ProjectPreflightError } from '../harness/project-input.js';
export { HarnessRpcClient } from '../harness/project-rpc-client.js';
export { runProjectRpc } from '../harness/project-rpc.js';
export type { HarnessRpcClientOptions, HarnessRpcReady, HarnessRpcTransport } from '../harness/project-rpc-client.js';
export { observeProjectRuntime, projectConfiguration, projectResult } from '../harness/project-runtime.js';
export { runInput, type RunInputResult } from '../harness/run-input.js';
export { runWithReport, type HarnessRuntimeRunOptions } from '../harness/run-report.js';
export { readHarnessResult } from '../harness/read-result.js';
export { createInputAdmission } from '../harness/input-admission.js';
export { createOwnedResources } from '../harness/owned-resources.js';
export { httpClient } from '../harness/http.js';
export { checkGitProject, seedTeamRepository, seededCheckoutInstruction } from '../harness/project-git.js';
export { initializeGitRepository, importGitTree, commitGitTree, isGitTreePath } from '../harness/git-tree.js';
export { decodeFileSeed as decodeFileTree, snapshotFileSeed as snapshotFileTree, completeDigest as completeFileTreeDigest } from './files/core-file-seed.js';
export { resolveFilePolicy } from './file-policy.js';
export { AnySwarmError } from '../errors.js';
export { requestHttp } from '../protocol/http-request.js';
export { stableStringify } from '../protocol/stable-json.js';
export { createSandbox } from './sandbox/opensandbox-backend.js';
export { createOpenSandboxManager, type OpenSandboxManagerOptions } from './sandbox/opensandbox-provider.js';
export { resolveSandboxConnection } from './sandbox/sandbox-connection.js';
export { createCodexExecutor, createExecutorAdapter, createPiExecutor, getExecutorCapabilities } from './sandbox/executor-driver.js';
export { EXECUTOR_ADAPTER_PROTOCOL } from './executor-adapter.js';
export type { BuiltinExecutorSelection, ExecutorAdapter, ExecutorSelection } from './executor-adapter.js';
export { DEFAULT_WORKER_IMAGE, workerImageFor } from './worker-image.js';
export { ServiceRegistry, serviceFromManifest, inProcessService, httpService, createInProcessAdapter, createHttpJsonAdapter, createServiceReplyAdapter } from './services.js';
export { mcpService } from './mcp-service.js';
export type { McpServiceOptions, McpHttpServiceOptions, McpStdioServiceOptions } from './mcp-service.js';
export type { ServiceLiveState, ServiceStateMetadata, ServiceStatePresentation, ServiceStateRead, ServiceStateSource } from './service-observation-types.js';
export { managedProcessLifecycle } from './service-process.js';
export type { ManagedProcessOptions } from './service-process.js';
export type { ServiceLifecycle, ServiceLifecycleContext, ServiceStorage, ServiceResources } from './service-lifecycle-types.js';
export type { ExecutorCapabilities, ExecutorKind, ModelConfig, RuntimeConnectionOptions, Sandbox, SandboxConfig, SandboxProviderConfig, SteeringMode } from './backend-config.js';
export type { ModelCapabilities, ModelProtocol, ModelStreamTerminal, ModelThinkingLevel, ModelThinkingLevelMap, ModelTransport } from './model/model-transport.js';
export type { FileBudget, FilePolicy } from './file-policy.js';
export type { OperationLimits } from './operation-queue.js';
export type { SandboxPreparation, SandboxProvider } from './sandbox/opensandbox-provider.js';
export type { SandboxManager } from './sandbox/opensandbox-backend.js';
export type { HttpJsonAdapterOptions, HttpServiceOptions, HttpServiceRequest, ServiceHandler, ServiceRegistration } from './services.js';
export type { JsonValue, ServiceAdapter, ServiceCaller, ServiceCapability, ServiceManifest, ServiceRequest, ServiceInterface, ServiceOperation, ServiceDefinition, ServiceRegistrationOptions, ServiceReply, ServiceCallMetadata, ServiceContent, ServicePublicError, ServiceProvider, ServiceToolMode } from './service-types.js';
export type { AgentAccess, AgentAccessGrant, AgentAccessMutation, AgentAccessPolicy, AgentAccessRequest, AgentInfo, AgentInitialInputResult, AgentListFilter, AgentSpawnReceipt, AgentStatus, CloseOptions, CloseReceipt, CollectionSpec, CompleteFileDigest, CompleteFileSnapshot, CompleteFileSnapshotOptions, ConditionalInputReceipt, CreateRuntimeOptions, RecoverRuntimeOptions, ErrorInfo, ErrorDiagnostic, FileEntry, FileReplaceOptions, FileReplaceReceipt, FileSnapshot, FileSnapshotOptions, FileTree, InputMode, InputReceipt, InterruptOptions, InterruptReceipt, PartialFileDigest, PartialFileSnapshot, PendingCleanup, Profile, ProfileDefinition, ProfileRegistration, ResourceError, Runtime, RuntimeEvent, RuntimeFiles, RuntimeManagementChange, RuntimeManagementSnapshot, RuntimeServiceDefinition, RuntimeServiceRegistration, RuntimeState, SendOptions, ServiceRetirement, SpawnOptions, StopOptions, StopReceipt, WorkspaceOptions, } from './types.js';
```

#### dist/src/core/types.d.ts

```ts
import type { OperationLimits } from './operation-queue.js';
import type { ModelConfig, RuntimeConnectionOptions, Sandbox, SteeringMode } from './backend-config.js';
import type { ExecutorSelection } from './executor-adapter.js';
import type { FilePolicy } from './file-policy.js';
import type { ServiceRegistration, ServiceRegistry } from './services.js';
import type { ServiceStorage, ServiceResources } from './service-lifecycle-types.js';
import type { ServiceStateRead, ServiceStateSource } from './service-observation-types.js';
import type { JsonValue, ServiceDefinition, ServiceToolMode, ServiceManifest } from './service-types.js';
import type { AgentSessionConfig, ContextInput, ContextInputReceipt, ContextSendOptions, RuntimeHooks, RuntimeSession, SessionEvent } from './session-types.js';
export {};
export interface Profile {
    session?: AgentSessionConfig;
    /** Optional Harness instructions added to the standard startup prompt. */
    addedSystemPrompt?: string;
    /** Local backend tools. Omitted uses backend defaults, [] disables local tools. */
    tools?: readonly string[];
    serviceToolMode?: 'direct' | 'code' | 'cli';
    model: string;
    image: string;
    writable: boolean;
    services?: Readonly<Record<string, readonly string[]>>;
    spawnProfiles?: readonly string[];
    allowContextFork?: boolean;
    env?: Readonly<Record<string, string>>;
    network?: {
        allow: readonly string[];
    };
    collect?: CollectionSpec;
}
export interface CreateRuntimeOptions {
    sandbox: Sandbox;
    executor?: ExecutorSelection;
    localWorker?: {
        backendPath?: string;
        onProgress?: (message: string) => void;
    };
    filePolicy?: FilePolicy;
    models: Readonly<Record<string, ModelConfig>>;
    connection?: RuntimeConnectionOptions;
    profiles: Readonly<Record<string, Profile>>;
    services: ServiceRegistry;
    maxAgents: number;
    outputDir: string;
    agentAccessPolicy?: AgentAccessPolicy;
    hooks?: RuntimeHooks;
    operationLimits?: OperationLimits;
    persistence?: {
        deploymentId: string;
        contract: string;
        retainForMs?: number;
    };
}
export interface RecoverRuntimeOptions extends CreateRuntimeOptions {
    runDirectory: string;
    cleanupOnly?: boolean;
    restoreService?(definition: RuntimeServiceDefinition): Promise<ServiceRegistration | undefined>;
}
export interface FileEntry {
    readonly encoding: 'utf8' | 'base64';
    readonly data: string;
    readonly mode?: 0o644 | 0o755;
}
export type FileTree = Readonly<Record<string, FileEntry>>;
export type CompleteFileDigest = `complete:sha256:${string}`;
export type PartialFileDigest = `partial:sha256:${string}`;
export interface FileSnapshotOptions {
    requestId: string;
    paths: readonly string[];
    maxBytes?: number;
}
export interface CompleteFileSnapshotOptions extends FileSnapshotOptions {
    paths: readonly ['.'];
}
export interface CompleteFileSnapshot {
    readonly agentId: string;
    readonly requestId: string;
    readonly version: number;
    readonly files: FileTree;
    readonly scope: 'complete';
    readonly digest: CompleteFileDigest;
}
export interface PartialFileSnapshot {
    readonly agentId: string;
    readonly requestId: string;
    readonly version: number;
    readonly files: FileTree;
    readonly scope: 'partial';
    readonly digest: PartialFileDigest;
}
export type FileSnapshot = CompleteFileSnapshot | PartialFileSnapshot;
export interface FileReplaceOptions {
    requestId: string;
    expectedDigest: CompleteFileDigest;
    files: FileTree;
    writable?: true;
}
export type FileReplaceReceipt = {
    readonly agentId: string;
    readonly requestId: string;
} & ({
    readonly status: 'completed';
    readonly digest: CompleteFileDigest;
    readonly writable: boolean;
} | {
    readonly status: 'failed';
    readonly error: ErrorInfo;
} | {
    readonly status: 'unknown';
});
export interface CollectionSpec {
    paths: readonly string[];
    includeGit: boolean;
    allowMissingGit?: boolean;
    maxBytes: number;
    required: boolean;
}
export type WorkspaceOptions = {
    id: string;
    mode: 'read-only' | 'read-write';
};
export interface SpawnOptions {
    session?: AgentSessionConfig;
    forkFrom?: string;
    requestId: string;
    profile: string;
    parentId?: string;
    writable?: boolean;
    files?: FileTree;
    bindings?: Readonly<Record<string, string>>;
    secretEnv?: Readonly<Record<string, string>>;
    workspace?: WorkspaceOptions;
    collect?: CollectionSpec;
}
/** Bounded framework facts for Host callers. Each identity names its own operation scope. */
export interface ErrorDiagnostic {
    readonly schemaVersion: 1;
    readonly layer: 'gateway' | 'executor' | 'runtime';
    readonly stage: 'upstream_request' | 'upstream_response' | 'upstream_stream' | 'downstream_delivery' | 'execution' | 'interrupt' | 'stop' | 'input_wait';
    readonly category: 'upstream_rejected' | 'missing_body' | 'invalid_content_type' | 'protocol_error' | 'terminal_missing' | 'usage_unavailable' | 'transport_failed' | 'delivery_failed' | 'model_failed' | 'interrupted' | 'stop_unconfirmed' | 'input_wait_failed';
    readonly runtimeId?: string;
    readonly agentId?: string;
    readonly modelRequestId?: string;
    readonly inputId?: string;
    readonly inputRequestId?: string;
    readonly controlOperationId?: string;
    readonly controlRequestId?: string;
    readonly upstreamStatus?: number;
    readonly upstreamRequestId?: string;
    readonly rejectionKind?: 'non_2xx' | 'missing_body' | 'invalid_content_type';
    readonly retryAfterSeconds?: number;
    readonly nextStep: 'check_host_credentials' | 'check_host_permissions' | 'inspect_request' | 'inspect_stop_receipt';
    readonly facts: Readonly<{
        control?: 'requested' | 'confirmed' | 'unconfirmed';
        dispatch?: 'started' | 'not_dispatched' | 'unknown';
        upstreamTerminal?: 'completed' | 'incomplete' | 'failed';
        protocolCheck?: 'passed' | 'failed' | 'not_performed';
        delivery?: 'complete' | 'failed' | 'unknown';
        interruption?: 'deadline' | 'downstream_disconnect' | 'credential_revoked' | 'gateway_closed' | 'executor_aborted' | 'unknown';
    }>;
}
export interface ErrorInfo {
    code: string;
    message: string;
    retryable: boolean;
    /** Host-only framework diagnostic. Guest-facing Services project their existing error contract. */
    diagnostic?: ErrorDiagnostic;
}
export interface ResourceError extends Error {
    code: string;
    operation: string;
    runtimeId?: string;
    agentId?: string;
    requestId?: string;
    cleanup: 'complete' | 'pending';
    reportPath?: string;
    details: readonly ErrorInfo[];
}
export type AgentStatus = 'starting' | 'idle' | 'running' | 'exited' | 'closing' | 'closed';
export interface AgentListFilter {
    parentId?: string | null;
    status?: AgentStatus | readonly AgentStatus[];
}
export interface AgentInfo {
    id: string;
    profile: string;
    parentId?: string;
    status: AgentStatus;
    latestOutput?: string;
    lastError?: ErrorInfo;
    lastStop?: StopReceipt;
}
export type InputMode = 'steer' | 'followUp';
export interface SendOptions {
    requestId: string;
    mode?: InputMode;
    source?: string;
    steeringMode?: SteeringMode;
    wakeIfIdle?: boolean;
}
export type InputReceipt = {
    inputId: string;
    status: 'accepted';
    disposition: 'started' | 'queued' | 'handled';
} | {
    inputId: string;
    status: 'unknown';
};
export type ConditionalInputReceipt = InputReceipt | {
    inputId: string;
    status: 'not-accepted';
    reason: 'idle';
};
export interface InterruptReceipt {
    diagnostic?: ErrorDiagnostic;
    interruptId: string;
    status: 'interrupted' | 'unknown';
    discardedInputHashes?: readonly string[];
}
export type AgentInitialInputResult = InputReceipt | {
    status: 'rejected';
    error: ErrorInfo;
} | null;
/** Built-in agent.spawn Service result, distinct from host Runtime.spawn. */
export interface AgentSpawnReceipt {
    agent: AgentInfo;
    initialInput: AgentInitialInputResult;
}
export type AgentEvent = {
    agentId: string;
} & ({
    type: 'workerProbe';
    requestId: string;
} | {
    type: 'modelDiagnostic';
    requestId: string;
    error: ErrorInfo;
} | SessionEvent | {
    type: 'output';
    text: string;
} | {
    type: 'settled';
    outcome: 'completed' | 'failed' | 'aborted';
    output?: string;
    error?: ErrorInfo;
} | {
    type: 'error';
    error: ErrorInfo;
    fatal: boolean;
} | {
    type: 'exit';
    reason: string;
    expected: boolean;
});
export type RuntimeEvent = AgentEvent | {
    type: 'agentChanged';
    agentId: string;
} | {
    type: 'runtimeChanged';
} | {
    type: 'subscriberGap';
    dropped: number;
} | {
    type: 'management';
    change: RuntimeManagementChange;
};
export type RuntimeState = 'open' | 'closing' | 'closed';
export interface InterruptOptions {
    requestId: string;
    timeoutMs?: number;
}
export interface StopOptions {
    timeoutMs?: number;
}
export interface CloseOptions {
    timeoutMs?: number;
}
export interface PendingCleanup {
    kind: 'agent' | 'bridge' | 'model' | 'backend' | 'report' | 'service';
    id: string;
    action: 'await-startup' | 'stop-execution' | 'archive-session' | 'collect-artifacts' | 'delete-sandbox' | 'close' | 'save' | 'retire-service';
    error?: ErrorInfo;
    resourceKey?: string;
    providerId?: string;
    sandboxId?: string;
    creation?: 'created' | 'pending' | 'absent';
    executionStopped?: boolean;
    expiresAt?: string | null;
    retention?: {
        reason: 'archive-session' | 'collect-artifacts';
        status: 'retained' | 'retain-at-risk';
        autoRenewing: boolean;
        deadline?: string;
        owner?: string;
    };
}
export interface StopReceipt {
    diagnostic?: ErrorDiagnostic;
    agentId: string;
    execution: 'stopped' | 'unknown';
    cleanup: 'complete' | 'pending';
    artifacts: readonly string[];
    sessionArchive?: string;
    errors: readonly ErrorInfo[];
    pending?: PendingCleanup;
}
export interface CloseReceipt {
    agents: readonly StopReceipt[];
    cleanup: 'complete' | 'pending';
    errors: readonly ErrorInfo[];
    pending: readonly PendingCleanup[];
    outputDir: string;
    reportPath?: string;
    evidence: {
        path?: string;
        recorded: number;
        lost: number;
        pending: number;
    };
}
export interface ProfileRegistration {
    readonly actorId?: string;
    readonly id: string;
    readonly requestId: string;
    readonly profile: Profile;
}
export interface ProfileDefinition {
    readonly actorId?: string;
    readonly id: string;
    readonly digest: string;
    readonly sequence: number;
    readonly profile: Profile;
}
export interface LegacyRuntimeServiceRegistration {
    readonly actorId?: string;
    readonly requestId: string;
    readonly registration: ServiceRegistration;
    readonly deploymentRef: string;
    readonly implementationId: string;
    readonly ownership: 'run' | 'external';
}
export type RuntimeServiceRegistration = LegacyRuntimeServiceRegistration | {
    readonly name: string;
    readonly service: ServiceDefinition;
    readonly toolMode?: ServiceToolMode;
    readonly requestId: string;
    readonly actorId?: string;
};
export interface ServiceRetirement {
    readonly actorId?: string;
    readonly serviceId: string;
    readonly requestId: string;
    readonly timeoutMs?: number;
}
export interface RuntimeServiceDefinition {
    readonly actorId?: string;
    readonly id: string;
    readonly manifest: ServiceManifest;
    readonly sequence: number;
    readonly state: 'registered' | 'starting' | 'ready' | 'stopping' | 'stopped' | 'retiring' | 'retired' | 'blocked';
    readonly instanceId?: string;
    readonly resource?: JsonValue;
    readonly storage?: ServiceStorage;
    readonly resources?: ServiceResources;
    readonly health?: JsonValue;
    readonly observationError?: ErrorInfo;
    readonly deploymentRef?: string;
    readonly implementationId?: string;
    readonly configurationFingerprint?: string;
    readonly ownership?: LegacyRuntimeServiceRegistration['ownership'] | 'managed' | 'attached';
    readonly error?: ErrorInfo;
}
export type AgentAccessRequest = {
    readonly runtimeId: string;
    readonly callerId: string;
    readonly agentId: string;
} & ({
    readonly operation: 'access_get';
} | {
    readonly operation: 'grant' | 'revoke';
    readonly serviceId: string;
    readonly operations: readonly string[];
});
export type AgentAccessPolicy = (request: AgentAccessRequest) => boolean;
export interface AgentAccess {
    readonly agentId: string;
    readonly version: number;
    readonly services: Readonly<Record<string, readonly string[]>>;
}
export interface AgentAccessMutation {
    readonly agentId: string;
    readonly serviceId: string;
    readonly operations: readonly string[];
    readonly requestId: string;
}
export type AgentAccessGrant = AgentAccessMutation & {
    readonly binding?: string;
};
export interface RuntimeManagementSnapshot {
    readonly recoveryBlockedServices?: readonly string[];
    readonly sequence: number;
    readonly profiles: readonly ProfileDefinition[];
    readonly services: readonly RuntimeServiceDefinition[];
    readonly access: readonly AgentAccess[];
}
export type RuntimeManagementChange = {
    readonly sequence: number;
    readonly caller: string;
    readonly requestId: string;
} & ({
    readonly operation: 'profile.register';
    readonly definition: ProfileDefinition;
} | {
    readonly operation: 'service.register' | 'service.retire' | 'service.start' | 'service.stop' | 'service.restart' | 'service.health';
    readonly definition: RuntimeServiceDefinition;
} | {
    readonly operation: 'access.grant' | 'access.revoke';
    readonly access: AgentAccess;
    readonly serviceId: string;
    readonly operations: readonly string[];
});
export interface Runtime {
    readonly id: string;
    readonly state: RuntimeState;
    diagnostics(): {
        renewing: number;
        eventReads: number;
        pendingSubscriberCallbacks: number;
        queues: Record<'prepare' | 'stop' | 'transfer' | 'reconcile', {
            active: number;
            queued: number;
        }>;
    };
    readonly session: RuntimeSession;
    spawn(options: SpawnOptions): Promise<AgentInfo>;
    get(agentId: string): Promise<AgentInfo>;
    list(filter?: AgentListFilter): Promise<AgentInfo[]>;
    interrupt(agentId: string, options: InterruptOptions): Promise<InterruptReceipt>;
    probeWorkerEvent(agentId: string, options: {
        requestId: string;
        timeoutMs?: number;
    }): Promise<{
        requestId: string;
        elapsedMs: number;
    }>;
    send(agentId: string, input: string, options: SendOptions & {
        wakeIfIdle?: true;
    }): Promise<InputReceipt>;
    send(agentId: string, input: string, options: SendOptions): Promise<ConditionalInputReceipt>;
    send(agentId: string, input: ContextInput, options: ContextSendOptions): Promise<ContextInputReceipt>;
    onEvent(handler: (event: RuntimeEvent) => void | Promise<void>): () => void;
    stop(agentId: string, options?: StopOptions): Promise<StopReceipt>;
    close(options?: CloseOptions): Promise<CloseReceipt>;
    readonly profiles: {
        register(input: ProfileRegistration): Promise<ProfileDefinition>;
        get(id: string): ProfileDefinition | null;
        list(): readonly ProfileDefinition[];
    };
    readonly access: {
        get(agentId: string): AgentAccess | null;
        grant(input: AgentAccessGrant): Promise<AgentAccess>;
        revoke(input: AgentAccessMutation): Promise<AgentAccess>;
    };
    readonly services: {
        register(input: RuntimeServiceRegistration): Promise<RuntimeServiceDefinition>;
        get(id: string): RuntimeServiceDefinition | null;
        list(): readonly RuntimeServiceDefinition[];
        listState(): readonly ServiceStateSource[];
        readState(serviceId: string): Promise<ServiceStateRead>;
        start(input: ServiceRetirement): Promise<RuntimeServiceDefinition>;
        stop(input: ServiceRetirement): Promise<RuntimeServiceDefinition>;
        restart(input: ServiceRetirement): Promise<RuntimeServiceDefinition>;
        health(serviceId: string): Promise<JsonValue>;
        retire(input: ServiceRetirement): Promise<RuntimeServiceDefinition>;
    };
    readonly management: {
        get(): RuntimeManagementSnapshot;
    };
    readonly files: RuntimeFiles;
}
export interface RuntimeFiles {
    snapshot(agentId: string, options: CompleteFileSnapshotOptions): Promise<CompleteFileSnapshot>;
    snapshot(agentId: string, options: FileSnapshotOptions): Promise<FileSnapshot>;
    replace(agentId: string, options: FileReplaceOptions): Promise<FileReplaceReceipt>;
}
```

#### dist/src/core/services.d.ts

```ts
import type { ServiceLifecycle } from './service-lifecycle-types.js';
import type { JsonValue, ServiceManifest, ServiceCaller, ServiceRequest, ServiceAdapter, ServiceCallMetadata, ServiceDefinition, ServiceInterface, ServiceProvider, ServiceRegistrationOptions, ServiceReply, ServiceToolMode } from './service-types.js';
export type * from './service-types.js';
export declare const SERVICE_IDENTIFIER: RegExp;
export interface ServiceRegistration {
    manifest: ServiceManifest;
    adapter: ServiceAdapter;
    lifecycle?: ServiceLifecycle;
    instanceId?: string;
    toolMode?: ServiceToolMode;
    provider?: ServiceProvider;
    directoryPending?: boolean;
    configurationFingerprint?: string;
    recoverySupported?: boolean;
}
export interface AdapterMetadata {
    transport: 'http-json';
    timeoutMs: number;
}
export interface ServiceInvocation {
    operation: string;
    attemptId?: string;
    input: unknown;
    envelope: {
        operation_id: string;
    };
    caller: ServiceCaller;
    signal?: AbortSignal;
    recordService?: (record: ServiceInvocationRecord) => void;
    assertAuthorized?: () => void;
    trackCompletion?: (completion: Promise<void>) => void;
}
export interface ServiceInvocationRecord {
    /** One Bridge HTTP attempt, independent of the logical operation identity. */
    attemptId?: string;
    accessVersion?: number;
    runtimeId: string;
    agentId: string;
    profile: string;
    serviceId: string;
    operation: string;
    operationId: string;
    state: string;
    outcome: string;
    requestOutcome?: ServiceCallMetadata['requestOutcome'];
    failureSource?: ServiceCallMetadata['failureSource'];
    error?: {
        code: string;
        retryable: boolean;
    };
}
/** Register host authentication material with the private trace redactor. */
export declare function registerServicePrivateValues(registrations: ReadonlyMap<string, ServiceRegistration>, register: (values: readonly string[]) => void): void;
/** Internal non-credential effective adapter configuration for run evidence. */
export declare function getAdapterMetadata(adapter: ServiceAdapter): Readonly<AdapterMetadata> | undefined;
export declare function isJson(value: unknown, seen?: Set<object>, depth?: number): value is JsonValue;
export declare function buildServiceRegistration(name: string, definition: ServiceDefinition, options?: ServiceRegistrationOptions): Readonly<ServiceRegistration>;
export declare function replaceServiceInterface(registration: Readonly<ServiceRegistration>, definition: ServiceInterface): Readonly<ServiceRegistration>;
export declare class ServiceRegistry {
    constructor();
    register(name: string, definition: ServiceDefinition, options?: ServiceRegistrationOptions): void;
    /** @deprecated Migrate with register(name, definition), or adapt existing Service hosts explicitly. */
    registerService(..._legacy: unknown[]): never;
}
/** Adapt an existing manifest-based integration while it retains the original provider contract. */
export declare function serviceFromManifest(registration: ServiceRegistration): [string, ServiceDefinition];
export declare function builtinAgentRegistration(manifest: ServiceManifest, adapter: ServiceAdapter): Readonly<ServiceRegistration>;
export declare function createInProcessAdapter(implementation: ServiceAdapter): ServiceAdapter;
export declare function snapshotServiceRegistration(registration: ServiceRegistration): Readonly<ServiceRegistration>;
export declare function snapshotServiceRegistry(services: ServiceRegistry): Map<string, Readonly<ServiceRegistration>>;
export declare class ServiceTransportError extends Error {
    readonly code: string;
    readonly details?: JsonValue;
    constructor(code: string, message: string, details?: JsonValue);
}
export declare function invokeServiceReply(registration: ServiceRegistration, { operation, input, envelope, attemptId, caller, signal, recordService, assertAuthorized, trackCompletion, }: ServiceInvocation, timeoutMs?: number): Promise<ServiceReply>;
/** Business result helper for the in-process compatibility paths. Bridge uses the full reply. */
export declare function invokeService(registration: ServiceRegistration, invocation: ServiceInvocation, timeoutMs?: number): Promise<JsonValue>;
export type ServiceHandler = (input: JsonValue, context: ServiceRequest) => JsonValue | Promise<JsonValue>;
export declare function inProcessService(definition: ServiceInterface, handlers: Readonly<Record<string, ServiceHandler>>, observation?: Pick<ServiceAdapter, 'readState'>): ServiceDefinition;
/** Bind an explicit provider-reply handler without inspecting arbitrary business values. */
export declare function createServiceReplyAdapter(invokeReply: NonNullable<ServiceAdapter['invokeReply']>): ServiceAdapter;
export declare function setAdapterPrivateValues(adapter: ServiceAdapter, values: readonly string[]): void;
export interface HttpServiceRequest {
    path: string;
    method: string;
    headers?: Readonly<Record<string, string>>;
    body?: JsonValue;
}
export interface HttpServiceOptions {
    url: string;
    token?: string;
    maxResponseBytes?: number;
    /** Stable application identity for configuration captured by request/response mapping closures. */
    recoveryIdentity?: JsonValue;
    operations: Readonly<Record<string, (input: JsonValue, context: ServiceRequest) => HttpServiceRequest>>;
    mapResponse?(response: {
        status: number;
        body: JsonValue;
    }, context: ServiceRequest): ServiceReply | Promise<ServiceReply>;
}
export declare function httpService(contract: ServiceInterface, options: HttpServiceOptions): ServiceDefinition;
/** Adapter for existing TaskPool Service hosts using the v2 envelope. */
export interface HttpJsonAdapterOptions {
    token?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
}
export declare function createHttpJsonAdapter({ token, timeoutMs, fetchImpl }?: HttpJsonAdapterOptions): ServiceAdapter;
```

#### dist/src/core/service-types.d.ts

```ts
import type { ServiceLiveState, ServiceStateMetadata } from './service-observation-types.js';
import type { ServiceLifecycle } from './service-lifecycle-types.js';
export type JsonValue = null | boolean | number | string | JsonValue[] | {
    [key: string]: JsonValue;
};
export type ServiceToolMode = 'direct' | 'code' | 'cli';
export interface ServiceOperation {
    description: string;
    inputSchema?: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
    sideEffect?: 'read' | 'write';
    idempotent?: boolean;
    timeoutMs?: number;
    usage?: string;
}
export interface ServiceInterface {
    description: string;
    operations: Readonly<Record<string, ServiceOperation>>;
}
export type ServiceProvider = 'in-process' | 'http' | 'mcp' | 'cli';
/** create allocates local adapter state only. Lifecycle hooks own resource acquisition. */
export interface ServiceDefinition {
    /** Captured provider implementation/configuration identity for recovery. */
    configurationFingerprint?: string;
    recoverySupported?: boolean;
    interface?: ServiceInterface;
    provider: ServiceProvider;
    endpoint?: ServiceManifest['endpoint'];
    /** A provider which discovers its operations during Runtime preparation. */
    discoversOperations?: boolean;
    create(): {
        adapter: ServiceAdapter;
        lifecycle?: ServiceLifecycle;
    };
}
export interface ServiceRegistrationOptions {
    toolMode?: ServiceToolMode;
}
export type ServiceContent = {
    type: string;
    [field: string]: JsonValue;
};
export type ServicePublicError = {
    code: string;
    message: string;
    details?: JsonValue;
    retryable?: boolean;
};
export interface ServiceCallMetadata {
    operationId: string;
    attemptId: string;
    requestOutcome: 'not_executed' | 'returned' | 'unknown';
    failureSource?: 'service' | 'bridge' | 'transport';
}
export type ServiceReply<T = JsonValue> = ({
    ok: true;
    result: T;
    content?: readonly ServiceContent[];
} | {
    ok: false;
    error: ServicePublicError;
    content?: readonly ServiceContent[];
}) & {
    meta?: ServiceCallMetadata;
};
export interface ServiceManifest {
    id: string;
    title: string;
    purpose: string;
    provider_version: string;
    contract_version: '2';
    toolMode?: ServiceToolMode;
    endpoint: {
        transport: 'in-process';
    } | {
        transport: 'http-json';
        url: string;
    };
    capabilities: readonly ServiceCapability[];
}
export interface ServiceCapability {
    name: string;
    operation: string;
    description: string;
    side_effect: 'read' | 'write';
    idempotent: boolean;
    help: {
        when: string;
        ref?: string;
    };
    input_schema: Record<string, unknown>;
    output_schema: Record<string, unknown>;
    errors: readonly {
        code: string;
        retryable: boolean;
    }[];
    path?: string;
    /** Host-registered invocation deadline, 1..86400000 ms. Defaults to 30000. */
    timeout_ms?: number;
}
export interface ServiceCaller {
    runtimeId: string;
    agentId: string;
    profile: string;
    binding?: string;
}
export interface ServiceRequest {
    manifest: ServiceManifest;
    capability: ServiceCapability;
    input: JsonValue;
    envelope: {
        operation_id: string;
        [key: string]: unknown;
    };
    caller: ServiceCaller;
    signal: AbortSignal;
    /** Recheck caller authority immediately before a Service commits its side effect. */
    assertAuthorized(): void;
}
export interface ServiceAdapter {
    invoke(request: ServiceRequest): JsonValue | Promise<JsonValue>;
    /** Explicit envelope variant for providers. The ordinary invoke method returns a business value. */
    invokeReply?(request: ServiceRequest): ServiceReply | Promise<ServiceReply>;
    /** Host confirmation that an uncertain HTTP write cannot continue to change remote state. */
    confirmQuiescent?(options: {
        signal: AbortSignal;
    }): boolean | Promise<boolean>;
    /** Optional host-only read of an explicitly public, bounded projection while ready. */
    readState?(options: {
        signal: AbortSignal;
    }): ServiceLiveState | Promise<ServiceLiveState>;
    /** Optional bounded host-only snapshot called during retirement or Runtime close. */
    exportState?(options: {
        signal: AbortSignal;
    }): JsonValue | Promise<JsonValue>;
    /** Optional public capture facts and declarative display hints for that exact export. */
    exportStateMetadata?(state: JsonValue): ServiceStateMetadata;
}
```

#### dist/src/core/service-lifecycle-types.d.ts

```ts
import type { JsonValue, ServiceInterface } from './service-types.js';
export interface ServiceStorage {
    readonly id: string;
    readonly path: string;
    readonly format: string;
}
export interface ServiceResources {
    readonly cpu?: number;
    readonly memoryMb?: number;
}
export interface ServiceLifecycleContext {
    readonly runtimeId: string;
    readonly serviceId: string;
    readonly runDirectory: string;
    readonly state: string;
    readonly signal: AbortSignal;
    readonly resource?: JsonValue;
    readonly storage?: ServiceStorage;
    recordStorage(storage: ServiceStorage): void;
    /** Save the resource identity immediately after allocation, before readiness. */
    recordResource(resource: JsonValue): void;
}
/** Host-only hooks. stop disconnects attached connections and releases managed resources. */
export interface ServiceLifecycle {
    readonly ownership: 'managed' | 'attached';
    readonly implementationId: string;
    readonly configurationFingerprint?: string;
    readonly storage?: ServiceStorage;
    readonly resources?: ServiceResources;
    validate?(resources: ServiceResources | undefined): void;
    discover?(context: ServiceLifecycleContext): Promise<ServiceInterface>;
    watchDirectory?(publish: (definition: ServiceInterface) => void): () => void;
    prepare(context: ServiceLifecycleContext): Promise<void>;
    ready?(context: ServiceLifecycleContext): Promise<boolean>;
    health?(context: ServiceLifecycleContext): Promise<JsonValue>;
    stop(context: ServiceLifecycleContext): Promise<void>;
    /** A disconnected instance has verified ownership for cleanup and cannot accept calls. */
    restore?(context: ServiceLifecycleContext): Promise<'ready' | 'stopped' | 'disconnected' | 'blocked'>;
}
```

#### dist/src/core/service-observation-types.d.ts

```ts
import type { JsonValue } from './service-types.js';
/** Data-only display hints evaluated against a JSON state using JSON Pointer. */
export interface ServiceStatePresentation {
    summary?: readonly {
        label: string;
        path: string;
    }[];
    tables?: readonly {
        title: string;
        path: string;
        columns: readonly {
            label: string;
            path: string;
        }[];
    }[];
}
/** Capture and business version facts supplied by the Service itself. */
export interface ServiceStateMetadata {
    capturedAt?: string;
    revision?: string;
    description?: string;
    presentation?: ServiceStatePresentation;
}
/** Explicit public projection produced by a running Service. */
export interface ServiceLiveState {
    readonly state: JsonValue;
    readonly capturedAt: string;
    readonly revision?: string;
    readonly presentation?: ServiceStatePresentation;
}
export interface ServiceStateSource {
    readonly name: string;
    readonly supported: boolean;
}
export type ServiceStateRead = (ServiceLiveState & {
    readonly status: 'available';
}) | {
    readonly status: 'unsupported' | 'timeout' | 'error' | 'unavailable';
    readonly reason: string;
    /** Last successful capture by this Service instance, when available. */
    readonly capturedAt?: string;
};
```

#### dist/src/core/service-process.d.ts

```ts
import type { JsonValue } from './service-types.js';
import type { ServiceLifecycle, ServiceLifecycleContext, ServiceStorage, ServiceResources } from './service-lifecycle-types.js';
export interface ManagedProcessOptions {
    readonly implementationId: string;
    readonly command: string;
    readonly args?: readonly string[];
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly storage?: ServiceStorage;
    readonly resources?: ServiceResources;
    readonly ready: (context: ServiceLifecycleContext) => Promise<boolean>;
    readonly health?: (context: ServiceLifecycleContext) => Promise<JsonValue>;
}
export type ProcessIdentity = {
    pid: number;
    startTime: string;
    bootId: string;
};
export declare function processIdentity(pid: number): Promise<ProcessIdentity | undefined>;
export declare function matchProcessIdentity(prior: ProcessIdentity): Promise<ProcessIdentity | undefined>;
export declare function stopManagedProcess(prior: ProcessIdentity, signal: AbortSignal): Promise<void>;
/** Same-host process ownership with argv execution and PID reuse protection. */
export declare function managedProcessLifecycle(options: ManagedProcessOptions): ServiceLifecycle;
```

#### dist/src/core/mcp-service.d.ts

```ts
import type { ServiceDefinition } from './service-types.js';
export interface McpHttpServiceOptions {
    url: string;
    token?: string;
}
export interface McpStdioServiceOptions {
    command: string;
    args?: readonly string[];
    env?: Readonly<Record<string, string>>;
    cwd?: string;
}
export type McpServiceOptions = McpHttpServiceOptions | McpStdioServiceOptions;
export declare function mcpService(options: McpServiceOptions): ServiceDefinition;
```

#### dist/src/core/sandbox/opensandbox-backend.d.ts

```ts
import type { AllocationLedger, AllocationRecord as LedgerAllocation } from '../allocation-ledger.js';
import type { BeforeCompactDecision, BeforeCompactRequest } from '../session-types.js';
import type { AgentEvent, ErrorInfo, InputMode, InterruptReceipt, Profile, SpawnOptions, SendOptions } from '../types.js';
import type { SessionFork } from '../../../scripts/core-session-fork.js';
import type { createCoreBridge } from '../bridge.js';
import { type createCoreModelAccess } from '../model/model-access.js';
import { type ResolvedFilePolicy } from '../file-policy.js';
export type BackendEvent = {
    [Kind in AgentEvent['type']]: Omit<Extract<AgentEvent, {
        type: Kind;
    }>, 'agentId'>;
}[AgentEvent['type']];
export type BackendInputReceipt = {
    status: 'unknown';
    reason: string;
} | {
    status: 'not-accepted';
    reason: 'idle';
} | {
    status: 'accepted';
    disposition: 'started' | 'queued' | 'handled';
};
interface InputSubmission {
    input: string | undefined;
    mode: InputMode;
    wakeIfIdle: boolean;
    first: boolean;
    receipt?: Exclude<BackendInputReceipt, {
        status: 'unknown';
    }>;
    work?: Promise<BackendInputReceipt>;
}
type SharedWorkspace = Extract<NonNullable<SpawnOptions['workspace']>, {
    id: string;
}>;
import type { WorkerFileReplace, WorkerFileSnapshot } from '../file-controls.js';
import type { FileReplaceOptions, FileSnapshotOptions } from '../types.js';
interface BackendAgent {
    workspace?: SharedWorkspace;
    id: string;
    provider: OpenSandboxProvider;
    manager: SandboxManager;
    onEvent(event: BackendEvent): void;
    onExecutionStart?: () => void;
    beforeCompact?: {
        timeoutMs: number;
        handler(request: Omit<BeforeCompactRequest, 'agentId' | 'profile' | 'signal'>): Promise<BeforeCompactDecision>;
    };
    onTrace?: (record: Readonly<Record<string, unknown>>) => void;
    cursor: number;
    output: string;
    error: ErrorInfo | null;
    outcome?: 'completed' | 'failed' | 'aborted';
    stopping: boolean;
    exited: boolean;
    eventPoll: ReturnType<typeof createWorkerEventPoll>;
    nativeExecuting: boolean;
    pendingInputs: number;
    historyLost?: boolean;
    started?: boolean;
    executionEpoch?: number;
    sessionReady?: boolean;
    executorVersion?: string;
    loadedResources?: readonly unknown[];
    activeMessageId?: string;
    sessionCommands?: Map<string, {
        fingerprint: string;
        command: string;
    }>;
    sessionReads?: Map<string, {
        fingerprint: string;
        command: string;
        result: Promise<unknown>;
    }>;
    decisions?: Set<string>;
    workerStartDispatched?: boolean;
    polling?: Promise<void>;
    eventRead?: Promise<boolean>;
    submissions?: Map<string, InputSubmission>;
    executionStopped?: boolean;
    lease?: {
        expiresAt: string | null;
        dueAt: number;
        work?: Promise<void>;
    };
    retaining?: 'archive-session' | 'collect-artifacts';
    retainAtRisk?: boolean;
    retainUntil?: string;
    deleting?: boolean;
    workerIdentity?: {
        workerInstanceId: string;
        streamEpoch: string;
    };
    recovery?: () => Promise<void>;
    uncertain?: boolean;
}
type WorkerRecord = {
    worker_sequence: number;
    worker_at?: string;
    [key: string]: any;
} & ({
    type: 'message_end';
    message: {
        role: string;
        content?: {
            type: string;
            text: string;
        }[];
        stopReason?: string;
        errorMessage?: string;
    };
} | {
    type: 'controller_probe';
    traceId: string;
} | {
    type: 'worker_error';
    message: string;
} | {
    type: 'worker_exit';
    code?: string | number;
    signal?: string;
} | {
    type: 'agent_start' | 'agent_settled';
    aborted?: boolean;
} | {
    type: 'message_start' | 'message_update' | 'core_before_compact' | 'core_before_compact_result' | 'core_context_disposition' | 'core_session_event' | 'core_session_ready' | 'core_service_directory' | 'compaction_start' | 'compaction_end' | 'queue_update' | 'thinking_level_changed' | 'summarization_retry_scheduled' | 'summarization_retry_attempt_start' | 'summarization_retry_finished' | 'auto_compaction_start' | 'auto_compaction_end' | 'auto_retry_start' | 'auto_retry_end';
    [key: string]: any;
} | {
    type: 'tool_execution_start' | 'tool_execution_update' | 'tool_execution_end';
    toolCallId: string;
    toolName?: string;
    args?: unknown;
    result?: unknown;
    partialResult?: unknown;
    isError?: boolean;
});
interface WorkerReply {
    records?: WorkerRecord[];
    state?: string;
    response?: {
        id?: string;
        command?: string;
        success?: boolean;
        error?: string;
        code?: string;
        data?: {
            disposition?: 'started' | 'queued' | 'handled';
            discardedInputHashes?: string[];
            [key: string]: any;
        };
    };
    status?: string;
}
type ExecutorStartup = {
    kind: 'codex';
    version: string;
    authMode: 'api-key';
    threadId: string;
} | {
    kind: string;
    version: string;
    protocol: string;
    capabilities: ExecutorCapabilities;
};
export interface SandboxManager {
    agentRpc(agentId: string, input: Record<string, unknown>, options: {
        timeoutMs: number;
        since?: number;
        transportTimeoutMs?: number;
        signal?: AbortSignal;
    }): Promise<WorkerReply>;
    coreFileOperation(agentId: string, action: 'snapshot', input: FileSnapshotOptions): Promise<WorkerFileSnapshot>;
    coreFileOperation(agentId: string, action: 'replace', input: FileReplaceOptions): Promise<WorkerFileReplace>;
    coreFileOperation(agentId: string, action: 'pause' | 'resume', input: {
        requestId: string;
    }): Promise<{
        paused: boolean;
        requestId: string;
    }>;
    coreSessionSnapshot(agentId: string): Promise<SessionFork>;
    collectCoreSession(agentId: string): AsyncIterable<import('../artifact-collection.js').ArtifactRecord>;
    ensureExecution(options: Record<string, unknown>): Promise<{
        sandbox_id: string;
    }>;
    agentVersions(options: {
        executionId: string;
        executor?: string;
        externalExecutor?: boolean;
    }): Promise<{
        piVersion?: string;
        [key: string]: unknown;
    }>;
    startAgent(options: Record<string, unknown>): Promise<{
        backend?: ExecutorStartup;
        isolation?: {
            cpu: number;
            memoryBytes: number;
            managementAuthentication: boolean;
        };
    } | undefined>;
    /** Return true only when confirmed stopped. Return false for no running executor before start dispatch.
     * Throw or return false for an unconfirmed stop after start dispatch, retaining the resource for retry. */
    stopAgent(agentId: string, signal: string, options: {
        preserveWorker: boolean;
    }): Promise<boolean>;
    collectCoreFiles(agentId: string, specification: NonNullable<Profile['collect']>): AsyncIterable<import('../artifact-collection.js').ArtifactRecord>;
    coreResource(agentId: string): {
        resourceKey: string;
        sandboxId?: string;
        creation: 'created' | 'pending' | 'absent';
        executionStopped: boolean;
        expiresAt?: string | null;
    } | undefined;
    /** Resolve after confirmed deletion or absence. Throw while the deletion outcome is uncertain. */
    stopExecution(agentId: string): Promise<unknown>;
    renewExecution?(resourceKey: string, minimumExpiresAtMs: number): Promise<{
        sandboxId: string;
        expiresAt: string;
    }>;
    close?(): Promise<void>;
}
interface BackendOptions {
    runtimeId: string;
    outputDir: string;
    bridge: Awaited<ReturnType<typeof createCoreBridge>>;
    modelAccess: Awaited<ReturnType<typeof createCoreModelAccess>>;
    registerPrivateValues?: (values: readonly unknown[]) => void;
    providers?: readonly OpenSandboxProvider[];
    durability?: {
        ledger: AllocationLedger;
        retainForMs: number;
        renewConcurrency: number;
    };
}
interface AllocationRecord {
    state: string;
    providerId: string;
    resourceKey: string;
    timeoutSeconds?: number;
    sandboxId?: string;
    observation?: string;
    rejection?: boolean;
    expiresAt?: string | null;
}
interface BackendSpawnOptions {
    agentId: string;
    profile: Profile;
    options?: SpawnOptions;
    signal?: AbortSignal;
    onEvent(event: BackendEvent): void;
    onExecutionStart?: () => void;
    beforeCompact?: {
        timeoutMs: number;
        handler(request: Omit<BeforeCompactRequest, 'agentId' | 'profile' | 'signal'>): Promise<BeforeCompactDecision>;
    };
    onTrace?: (record: Readonly<Record<string, unknown>>) => void;
    recordAllocation(record: AllocationRecord): void;
}
import type { CreateRuntimeOptions } from '../types.js';
import type { ExecutorCapabilities, OpenSandboxBackendConfig, Sandbox, SandboxConfig, SandboxProviderConfig } from '../backend-config.js';
import { type ExecutorDriver } from './executor-driver.js';
import { createWorkerEventPoll } from '../worker-event-poll.js';
import { type OpenSandboxProvider } from './opensandbox-provider.js';
export type ResolvedOpenSandboxBackendConfig = Omit<OpenSandboxBackendConfig, 'executor'> & {
    readonly driver: Readonly<ExecutorDriver>;
    readonly filePolicy: ResolvedFilePolicy;
};
export declare function createSandbox(config?: SandboxConfig | SandboxProviderConfig): Sandbox;
export declare function claimOpenSandboxBackend(handle: Sandbox, options: Pick<CreateRuntimeOptions, 'models' | 'executor' | 'connection' | 'filePolicy'>): ResolvedOpenSandboxBackendConfig;
export declare function openOpenSandboxBackend(config: ResolvedOpenSandboxBackendConfig, { runtimeId, outputDir, bridge, modelAccess, registerPrivateValues, durability, providers, }: BackendOptions): Promise<{
    sessionCapabilities(agentId: string): import("../session-types.js").AgentSessionCapabilities | undefined;
    spawn({ agentId, profile, options, signal, onEvent, onExecutionStart, onTrace, recordAllocation, beforeCompact }: BackendSpawnOptions): Promise<{
        providerId: string;
        resourceKey: string;
        sandboxId: string;
        versions: {
            [x: string]: unknown;
            piVersion?: string;
        };
        providerVersion: string | undefined;
        effective: {
            cpu: number;
            memoryBytes: number;
            managementAuthentication: boolean;
        } | undefined;
        backend?: ExecutorStartup | undefined;
    }>;
    recover(record: LedgerAllocation, handlers: Pick<BackendSpawnOptions, 'onEvent' | 'onExecutionStart' | 'onTrace' | 'beforeCompact'>): Promise<{
        available: boolean;
        executionStopped: boolean;
        terminal: boolean;
    }>;
    resume(agentId: string): void;
    snapshotFiles(agentId: string, input: FileSnapshotOptions): Promise<WorkerFileSnapshot>;
    replaceFiles(agentId: string, input: FileReplaceOptions): Promise<WorkerFileReplace>;
    send(agentId: string, input: string | undefined, { mode, inputId, steeringMode, executionEpoch, wakeIfIdle, queryOnly }: {
        mode: InputMode;
        inputId: string;
        steeringMode?: SendOptions['steeringMode'];
        executionEpoch: number;
        wakeIfIdle: boolean;
        queryOnly?: boolean;
    }): Promise<BackendInputReceipt>;
    diagnostics(): {
        eventReads: number;
        renewing: number;
    };
    probeWorkerEvent(agentId: string, id: string, timeoutMs: number): Promise<void>;
    sessionCommand(agentId: string, command: string, payload: Record<string, unknown>, query: boolean): Promise<unknown>;
    interrupt(agentId: string, { interruptId, executionEpoch }: {
        interruptId: string;
        executionEpoch: number;
    }): Promise<Omit<InterruptReceipt, 'interruptId'>>;
    stopExecution(agentId: string): Promise<{
        collectable: boolean;
    }>;
    collectSession(agentId: string): AsyncGenerator<import("../artifact-collection.js").ArtifactRecord, void, any>;
    collect(agentId: string, specification: NonNullable<Profile['collect']>): AsyncGenerator<import("../artifact-collection.js").ArtifactRecord, void, any>;
    resource(agentId: string): {
        resourceKey: string;
        sandboxId?: string;
        creation: 'created' | 'pending' | 'absent';
        executionStopped: boolean;
        expiresAt?: string | null;
        providerId: string | undefined;
        retention?: {
            reason: "archive-session" | "collect-artifacts";
            status: "retain-at-risk" | "retained";
            autoRenewing: boolean;
            deadline?: string | undefined;
            owner?: string | undefined;
        } | undefined;
    } | undefined;
    retain(agentId: string, reason: NonNullable<BackendAgent['retaining']>, deadline?: string): void;
    finishRetention(): Promise<void>;
    destroy(agentId: string): Promise<void>;
    detach(): Promise<void>;
    close(): Promise<void>;
}>;
export {};
```

#### dist/src/core/sandbox/executor-driver.d.ts

```ts
import { resolvePiModelCatalog } from '../model/model-catalog.js';
import type { ExecutorCapabilities, ModelConfig } from '../backend-config.js';
import { type BuiltinExecutorSelection, type ExecutorAdapter, type ExecutorSelection } from '../executor-adapter.js';
type Model = ModelConfig;
export interface ExecutorDriver {
    readonly kind: string;
    readonly name: string;
    readonly version?: string;
    readonly capabilities: ExecutorCapabilities;
    readonly adapter?: ExecutorAdapter;
    readonly defaultMaxOutputTokens?: null;
    assertEnvironment?(environment: Readonly<Record<string, string>> | undefined): void;
    modelCatalogResource?(model: Model): ReturnType<typeof resolvePiModelCatalog>;
    credentials(model: Model, baseUrl: string, token: string): {
        environment: Record<string, string>;
        secretEnvironment: Record<string, string>;
    };
    start(options: {
        model: Model;
        baseUrl: string;
        forkSession: boolean;
        version: string;
    }): {
        command: 'pi';
        args: string[];
    } | {
        command: 'codex';
        args: string[];
        codex: {
            model: string;
            baseUrl: string;
            version: string;
        };
    } | {
        command: string;
        args: [];
        externalExecutor: ExecutorAdapter;
    };
}
/** Preserve the contract for explicitly prepared deployments without a version pin. */
export declare function legacyImageExecutorVersion(kind: string): "0.172.0" | "1.3.0" | undefined;
export declare function createPiExecutor({ version }?: {
    version?: string;
}): BuiltinExecutorSelection;
export declare function createCodexExecutor({ version }?: {
    version?: string;
}): BuiltinExecutorSelection;
export declare function createExecutorAdapter(input: ExecutorAdapter): ExecutorAdapter;
export declare function selectExecutorDriver(executor?: unknown): Readonly<ExecutorDriver>;
export declare function getExecutorCapabilities(executor: ExecutorSelection): ExecutorCapabilities;
export {};
```

#### dist/src/core/backend-config.d.ts

```ts
declare const sandboxBrand: unique symbol;
export interface Sandbox {
    readonly [sandboxBrand]: true;
}
import type { OpenSandboxProvider, SandboxProvider } from './sandbox/opensandbox-provider.js';
import type { ModelCapabilities, ModelProtocol, ModelTransport } from './model/model-transport.js';
import type { ExecutorSelection } from './executor-adapter.js';
export interface SandboxProviderConfig {
    provider: SandboxProvider;
    timeoutSeconds?: number;
}
export interface SandboxConfig {
    kind?: 'opensandbox';
    endpoint?: string;
    /** Migration alias for endpoint. */
    lifecycleBaseUrl?: string;
    apiKey?: string;
    execdToken?: string;
    endpointHost?: string;
    useServerProxy?: boolean;
    /** Assertion by the deployment administrator. Smoke verifies the actual policy. */
    egressMode?: 'dns+nft';
    resourceLimits?: {
        cpu: string;
        memory: string;
    };
    resourceRequests?: {
        cpu: string;
        memory: string;
    };
    commandTimeoutMs?: number;
    timeoutSeconds?: number;
    isolation?: {
        network?: 'local-docker';
        disk: {
            bytes: number;
            inodes: number;
        };
    } | {
        network?: 'api';
        disk?: {
            bytes: number;
            inodes?: never;
        };
    };
}
export type ExecutorKind = 'pi' | 'codex';
export type SteeringMode = 'all' | 'one-at-a-time';
export interface ExecutorCapabilities {
    readonly session?: import('./session-types.js').AgentSessionCapabilities;
    readonly activeSteer: boolean;
    readonly followUp: boolean;
    readonly conditionalInput: boolean;
    readonly queuedInputCancellation: boolean;
    readonly contextFork: boolean;
    readonly steeringModes: readonly SteeringMode[];
}
export interface ModelConfig {
    provider: string;
    model: string;
    protocol?: ModelProtocol | ModelTransport;
    capabilities?: ModelCapabilities;
    upstream: {
        url: string;
        headers: Readonly<Record<string, string>>;
    };
}
export interface RuntimeConnectionOptions {
    publicUrl?: string;
    bindHost?: string;
    bindPort?: number;
    advertiseHost?: string;
    bridge?: {
        host?: string;
        publicUrl?: string;
    };
    modelGateway?: {
        host?: string;
        advertiseHost?: string;
        publicUrl?: string;
        requestTimeoutMs?: number;
        maxOutputTokens?: number | null;
        /** Maximum new upstream attempts per Runtime and model alias, including unknown outcomes. */
        maxRequests?: number;
    };
}
export interface OpenSandboxBackendConfig {
    /** Defaults to Pi. Runtime resolves this selection at assembly. */
    executor?: ExecutorSelection;
    sandbox: {
        lifecycleBaseUrl?: string;
        apiKey?: string;
        execdToken?: string;
        endpointHost?: string;
        useServerProxy?: boolean;
        egressMode?: 'dns+nft';
        publicUrl?: string;
        advertiseHost?: string;
        resourceLimits?: {
            cpu: string;
            memory: string;
        };
        resourceRequests?: {
            cpu: string;
            memory: string;
        };
        commandTimeoutMs?: number;
        /** Sandbox creation lifetime in seconds; safe integer >= 60, default 3600. Provider limits also apply. */
        timeoutSeconds?: number;
    };
    callback?: {
        host: string;
        port: number;
        publicUrl: string;
    };
    bridge: {
        host: string;
        publicUrl: string;
    };
    modelGateway: {
        host: string;
        advertiseHost?: string;
        publicUrl?: string;
        requestTimeoutMs?: number;
        /** Cap new upstream attempts per Runtime and model alias, including unknown outcomes. */
        maxRequests?: number;
        /** null preserves executor output parameters without a host token clamp. */
        maxOutputTokens?: number | null;
    };
    models: Readonly<Record<string, ModelConfig>>;
    provider?: SandboxProvider & OpenSandboxProvider;
    isolation: {
        network: 'api' | 'provider';
        disk?: never;
    };
}
export {};
```

#### dist/src/core/sandbox/opensandbox-provider.d.ts

```ts
import type { OpenSandboxBackendConfig, SandboxConfig } from '../backend-config.js';
import type { SandboxManager } from './opensandbox-backend.js';
export interface OpenSandboxManagerOptions extends Pick<SandboxConfig, 'useServerProxy' | 'egressMode' | 'resourceLimits'> {
    endpoint: string;
    apiKey: string;
    image: string;
}
/** Reuse the authenticated OpenSandbox transport inside a custom Sandbox Provider. */
export declare function createOpenSandboxManager({ endpoint, apiKey, image, useServerProxy, egressMode, resourceLimits }: OpenSandboxManagerOptions): SandboxManager & {
    preflight(): Promise<unknown>;
    close(): Promise<void>;
};
export interface SandboxPreparation {
    sandboxId: string;
    agent: {
        agent_id: string;
        runtime_id: string;
        resource_key: string;
    };
    bridgeUrl: string;
    modelUrl: string;
    additionalEndpoints: readonly string[];
    workspace?: {
        id: string;
        mode: 'read-only' | 'read-write';
    };
    assertOpen(): void;
}
export interface SandboxProvider {
    readonly id: string;
    readonly version: string;
    readonly capabilities: Readonly<{
        sharedWorkspace?: boolean;
        networkAllowlist?: boolean;
    }>;
    preflight(): Promise<void>;
    openManager(image: string): SandboxManager;
    prepareSandbox(input: SandboxPreparation): Promise<void>;
    createSharedWorkspace?(runtimeId: string, workspaceId: string): Promise<void>;
    deleteSharedWorkspace?(runtimeId: string, workspaceId: string): Promise<void>;
}
export interface OpenSandboxProvider {
    readonly id: string;
    readonly version?: string;
    readonly capabilities?: SandboxProvider['capabilities'];
    preflight?(): Promise<void>;
    beforeAllocation?(): Promise<void>;
    openManager(image: string): SandboxManager;
    prepareSandbox(input: SandboxPreparation): Promise<void>;
    createSharedWorkspace(runtimeId: string, workspaceId: string): Promise<void>;
    deleteSharedWorkspace(runtimeId: string, workspaceId: string): Promise<void>;
}
export declare function createApiOpenSandboxProvider({ sandbox }: OpenSandboxBackendConfig): OpenSandboxProvider;
export declare function adaptSandboxProvider(provider: SandboxProvider): SandboxProvider & OpenSandboxProvider;
```

#### dist/src/core/sandbox/sandbox-connection.d.ts

```ts
import type { LocalExecutorSelection } from './local-executor.js';
export declare const defaultLifecycleUrl = "http://127.0.0.1:8080/v1";
export declare function loopbackLifecycle(url: string): URL | undefined;
export declare function localApiKeyPath(url: URL): string;
interface ConnectionInput {
    endpoint?: string;
    lifecycleBaseUrl?: string;
    apiKey?: string;
    endpointHost?: string;
    advertiseHost?: string;
    advertiseHostDiscovery?: 'docker-network';
    publicUrl?: string;
    image?: string;
    useServerProxy?: boolean;
    egressMode?: 'dns+nft';
    management?: 'local' | 'existing';
    providerId?: string;
    localExecutor?: LocalExecutorSelection;
    preparedImage?: string;
}
export declare function lifecycleUrl(value: string, field: string): string;
export declare function normalizeRuntimePublicUrl(value: string): string;
export declare function discoverDockerCallbackHost(): string | undefined;
export declare function resolveSandboxConnectionWithSources(input?: ConnectionInput, scope?: string, { useSaved, discoverHost }?: {
    discoverHost?: boolean | undefined;
    useSaved?: boolean | undefined;
}): {
    lifecycleBaseUrl: string;
    apiKey: string | undefined;
    advertiseHost: string | undefined;
    advertiseHostDiscovery: "docker-network" | undefined;
    publicUrl: string | undefined;
    image: string | undefined;
    useServerProxy: boolean | undefined;
    egressMode: "dns+nft" | undefined;
    endpointHost: undefined;
    endpointSource: string;
    management: "existing" | "local" | undefined;
    providerId: string | undefined;
    localExecutor: LocalExecutorSelection | undefined;
    preparedImage: string | undefined;
    sources: {
        lifecycleBaseUrl: string;
        advertiseHost: string | undefined;
        image: string | undefined;
    };
};
export declare function resolveSandboxConnection(input?: ConnectionInput, scope?: string, { useSaved, discoverHost, includePreparedImage }?: {
    discoverHost?: boolean | undefined;
    includePreparedImage?: boolean | undefined;
    useSaved?: boolean | undefined;
}): {
    lifecycleBaseUrl: string;
    apiKey: string | undefined;
    advertiseHost: string | undefined;
    publicUrl: string | undefined;
    image: string | undefined;
    useServerProxy: boolean | undefined;
    egressMode: "dns+nft" | undefined;
    endpointHost: undefined;
    endpointSource: string;
    executor: import("../backend-config.js").ExecutorKind | undefined;
    preparedImage?: string | undefined;
};
export declare function saveSandboxConnection(input: ConnectionInput & {
    lifecycleBaseUrl: string;
}): Promise<void>;
export declare function loadAnySwarmConfig(filename: string): Promise<unknown>;
export {};
```

<!-- END GENERATED REFERENCE -->
