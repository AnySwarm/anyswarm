import { frontierDemo } from './demo.js';
import { modelFromEnvironment, smallBudget } from './config.js';

export default frontierDemo({
  // Run anyswarm setup to choose an executor and Worker, or set executor, image,
  // sandbox and connection here for an existing OpenSandbox deployment.
  // Set ANYSWARM_MODEL_PROVIDER, ANYSWARM_MODEL_ID and ANYSWARM_MODEL_URL.
  // Optional: ANYSWARM_MODEL_PROTOCOL (responses by default) and ANYSWARM_MODEL_TOKEN.
  // You can replace this model with your own ModelConfig, including capabilities
  // from your provider catalog for a reasoning model. Keep tokens in the environment.
  model: modelFromEnvironment(),
  budget: { ...smallBudget },
  // For timed runs, set continueAfterTrainBudget: true to keep reviewing and
  // testing locally after the last train admission, within the model budget.
});
