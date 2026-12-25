import { GenerationError, type GenerationProfileDefinitionV1 } from '../../model/generation';

export function validateAnswers(definition: GenerationProfileDefinitionV1, answers: Array<{ id: string; value: unknown }>): void {
  const allowedQuestionIds = new Set(definition.questions.map((question) => question.id));
  if (answers.length !== allowedQuestionIds.size || new Set(answers.map((answer) => answer.id)).size !== allowedQuestionIds.size ||
    answers.some((answer) => !allowedQuestionIds.has(answer.id))) {
    throw new GenerationError('GENERATION_REQUEST_INVALID', 'Reviewed generation answers do not match the profile');
  }
  for (const question of definition.questions) {
    const answer = answers.find((candidate) => candidate.id === question.id);
    validateAnswer(question, answer?.value);
  }
}

function validateAnswer(question: GenerationProfileDefinitionV1['questions'][number], value: unknown): void {
  const absent = value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
  if (absent) {
    if (question.required) throw new GenerationError('GENERATION_REQUEST_INVALID', `Generation answer '${question.id}' is required`);
    return;
  }
  const options = question.options?.map((option) => option.value) ?? [];
  switch (question.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw new GenerationError('GENERATION_REQUEST_INVALID', `Generation answer '${question.id}' must be boolean`);
      return;
    case 'multiEnum':
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !options.includes(item)) ||
        new Set(value).size !== value.length) {
        throw new GenerationError('GENERATION_REQUEST_INVALID', `Generation answer '${question.id}' is invalid`);
      }
      return;
    case 'enum':
      if (typeof value !== 'string' || !options.includes(value)) {
        throw new GenerationError('GENERATION_REQUEST_INVALID', `Generation answer '${question.id}' is invalid`);
      }
      return;
    case 'date':
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
        new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
        throw new GenerationError('GENERATION_REQUEST_INVALID', `Generation answer '${question.id}' must be an ISO date`);
      }
      return;
    case 'text':
    case 'textarea':
      if (typeof value !== 'string' || (question.maxLength !== undefined && value.length > question.maxLength)) {
        throw new GenerationError('GENERATION_REQUEST_INVALID', `Generation answer '${question.id}' is invalid`);
      }
      return;
  }
}
