// Constrain the planner's answer on the tool-free request. References, file
// existence and check ownership still require validation against the workspace.
const string = { type: 'string' };
const strings = { type: 'array', items: string };

/** @param {Record<string, unknown>} properties @param {string[]} [required] */
function object(properties, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false };
}

const brief = object({ outcome: string, currentState: string, scope: string, constraints: string });
const acceptance = object({ id: string, criterion: string, argv: strings }, ['id', 'criterion']);
const slice = object(
  {
    key: string,
    role: { enum: ['builder', 'tester', 'reviewer', 'documenter'] },
    title: string,
    assignment: string,
    checkIds: strings,
    readFirst: strings,
    dependsOn: strings,
  },
  ['key', 'role', 'title', 'assignment', 'checkIds'],
);
const task = object({
  title: string,
  brief,
  acceptance: { type: 'array', items: acceptance },
  slices: { type: 'array', items: slice },
});

export const planResponseFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'project_plan',
    strict: true,
    schema: { anyOf: [object({ tasks: { type: 'array', items: task } }), object({ question: string })] },
  },
};
