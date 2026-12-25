export const MODEL_TASK_LEARNING_SCHEMA = Object.freeze({ removed: true, code: 'COUNCIL_REMOVED' });
export class ModelTaskLearningRegistry {
  constructor() { this.removed = true; }
  async record() { return { removed: true, code: 'COUNCIL_REMOVED' }; }
}
