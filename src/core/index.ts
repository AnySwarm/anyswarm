// Author-facing Swarm Program API. The focused package entries allow a reader
// or builder to load without importing any runtime or deployment adapters.
export { defineSwarm } from '../build/index.js';
export { createHost, readOnly } from '../run/index.js';
export { openRecord } from '../analysis/index.js';
export type { Agent, AgentPort, Activation, Controller, Grant, Handle, Host, Medium, Program,
  ReadSide, RecordReader, Report, SafetyEnvelope, Setup, Topic, Wake } from '../contracts/sdk.js';
export type { HostOptions } from '../run/options.js';

// The separately deployed sandbox Runtime still serves the bundled applications.
// Program execution never enters this path.
import { claimOpenSandboxBackend, openOpenSandboxBackend } from './sandbox/opensandbox-backend.js';
import { createRuntime as create, recoverRuntime as recover } from './runtime.js';
import type { CreateRuntimeOptions, RecoverRuntimeOptions, Runtime } from './types.js';

// Resolve the deployment in one place for both new and recovered sandbox sessions.
const sandboxDriver = { claimOpenSandboxBackend, openOpenSandboxBackend };
export function createRuntime(options: CreateRuntimeOptions): Promise<Runtime> {
  return create(sandboxDriver, options);
}

export function recoverRuntime(options: RecoverRuntimeOptions): Promise<Runtime> {
  return recover(sandboxDriver, options);
}

export type * from './session-types.js';
export { createHarnessSession } from '../harness/project-harness.js';
export type {
  Harness, HarnessContext, HarnessInput, HarnessInputHandler, HarnessInputPreparation, HarnessJson, HarnessStatusInfo,
  ProjectHarness, ProjectHarnessContext, ProjectHarnessResult,
} from '../harness/project-harness.js';
export type {
  HarnessAgentHandler, HarnessAgentReceipt, HarnessAgentRegistration, HarnessAgents, HarnessAnswer,
  HarnessAnswerReceipt, HarnessCapability, HarnessDescriptor, HarnessEvent, HarnessInputDescriptor,
  HarnessInputReceipt, HarnessLifetime, HarnessOperation, HarnessPhase, HarnessQuestion, HarnessQuestionKind,
  HarnessQuestionRequest, HarnessQuestionSource, HarnessRequest, HarnessDispatchRequest, HarnessResult, HarnessSession,
  HarnessServices, HarnessSessionOptions, HarnessStartReceipt, HarnessState, HarnessStopReceipt, HarnessSubscriptionOptions,
} from '../harness/harness-session-types.js';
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
export type { JsonValue, ServiceAdapter, ServiceCaller, ServiceCapability, ServiceManifest, ServiceRequest, ServiceInterface,
  ServiceOperation, ServiceDefinition, ServiceRegistrationOptions, ServiceReply, ServiceCallMetadata, ServiceContent, ServicePublicError,
  ServiceProvider, ServiceToolMode } from './service-types.js';
export type {
  AgentAccess, AgentAccessGrant, AgentAccessMutation, AgentAccessPolicy, AgentAccessRequest,
  AgentInfo, AgentInitialInputResult, AgentListFilter, AgentSpawnReceipt, AgentStatus, CloseOptions, CloseReceipt,
  CollectionSpec, CompleteFileDigest, CompleteFileSnapshot, CompleteFileSnapshotOptions, ConditionalInputReceipt,
  CreateRuntimeOptions, RecoverRuntimeOptions, ErrorInfo, ErrorDiagnostic, FileEntry, FileReplaceOptions, FileReplaceReceipt, FileSnapshot, FileSnapshotOptions,
  FileTree, InputMode, InputReceipt, InterruptOptions, InterruptReceipt, PartialFileDigest, PartialFileSnapshot,
  PendingCleanup, Profile, ProfileDefinition, ProfileRegistration, ResourceError, Runtime, RuntimeEvent, RuntimeFiles,
  RuntimeManagementChange, RuntimeManagementSnapshot, RuntimeServiceDefinition, RuntimeServiceRegistration,
  RuntimeState, SendOptions, ServiceRetirement, SpawnOptions,
  StopOptions, StopReceipt, WorkspaceOptions,
} from './types.js';
