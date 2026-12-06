const { randomInt } = require('node:crypto');

const topics = [
  { value: 'mixed', label: 'Mixed topics' },
  { value: 'React', label: 'React' },
  { value: 'Express', label: 'Express' },
  { value: 'MongoDB', label: 'MongoDB' },
];
const difficulties = [
  { value: 'foundation', label: 'Foundation' },
  { value: 'intermediate', label: 'Intermediate' },
];
const lengths = [1, 2, 3];
const interviewOptions = {
  topics, difficulties, lengths,
  defaults: { topic: 'mixed', difficulty: 'intermediate', length: 3 },
};
const maxInterviewLength = Math.max(...lengths);
const rubricVersion = 'full-stack-v1';

const legacyRubrics = {
  'react-state-effects': [
    { key: 'request-lifecycle', label: 'Request lifecycle', guide: 'Explain when the request runs, effect dependencies, and how the response updates component state.' },
    { key: 'request-states', label: 'Loading and errors', guide: 'Describe loading, success, and failure states, including handling unsuccessful HTTP responses.' },
    { key: 'cleanup', label: 'Cleanup and stale responses', guide: 'Cancel the request or ignore stale results when dependencies change or the component unmounts.' },
  ],
  'express-private-api': [
    { key: 'authentication', label: 'Authentication', guide: 'Verify the signed-in identity server-side before accessing a report.' },
    { key: 'ownership', label: 'Report ownership', guide: 'Query by both report ID and authenticated user ID. Derive ownership from the authenticated identity.' },
    { key: 'responses', label: 'Validation and responses', guide: 'Validate the report ID and describe appropriate responses for unauthenticated, absent, and accessible reports.' },
  ],
  'mongodb-user-history-index': [
    { key: 'index-shape', label: 'Compound index', guide: 'Specify a compound index with user ID first and creation date descending.' },
    { key: 'query-fit', label: 'Query and sort', guide: 'Explain how the equality filter on the user and date sort align with the index keys.' },
    { key: 'performance', label: 'Performance and trade-offs', guide: 'Explain how the index avoids an in-memory sort or limits scanned records, with a write/storage cost or a verification method.' },
  ],
};

function legacyQuestion(key, topic, prompt) {
  return { key, topic, prompt, difficulty: 'intermediate', rubricVersion, rubric: legacyRubrics[key] };
}

const legacyQuestions = [
  legacyQuestion('react-state-effects', 'React', 'How would you load data from an API in a React component and handle loading, failure, and cleanup?'),
  legacyQuestion('express-private-api', 'Express', 'How would you design an Express endpoint that lets a signed-in user read their own interview report?'),
  legacyQuestion('mongodb-user-history-index', 'MongoDB', 'Which MongoDB index would you use to list one user’s interview history from newest to oldest, and why?'),
];

function question(key, topic, difficulty, prompt, criteria) {
  return {
    key, topic, difficulty, prompt, rubricVersion,
    rubric: criteria.map(([label, guide], index) => ({ key: `criterion-${index + 1}`, label, guide })),
  };
}

const catalog = [
  ...legacyQuestions,
  question('react-controlled-input', 'React', 'foundation', 'How would you build a React text input whose value stays in sync with component state?', [
    ['State', 'Initialize a string value with useState.'],
    ['Controlled value', 'Set the input value from state and update it from the change event.'],
    ['Form behavior', 'Use the current state on submission and explain how to reset or validate it.'],
  ]),
  question('react-list-keys', 'React', 'foundation', 'Why does React need keys when rendering a list of editable items?', [
    ['Identity', 'Explain how keys identify siblings across renders.'],
    ['Stable source', 'Use an ID that stays with each item.'],
    ['Reordering', 'Explain how an index key can associate existing state with the wrong item after insertion or reorder.'],
  ]),
  question('react-props-state', 'React', 'foundation', 'What is the difference between props and state in React, and how can a child ask its parent to change a value?', [
    ['Props', 'Describe props as inputs passed by the parent.'],
    ['State', 'Describe state as component-owned data updated with a setter.'],
    ['Data flow', 'Pass a callback to the child that the parent uses to update its state.'],
  ]),
  question('react-shared-state', 'React', 'intermediate', 'Two sibling components edit and display the same interview draft. Where would you keep the draft state and how would updates flow?', [
    ['Single source', 'Lift the shared draft to the closest common owner.'],
    ['Updates', 'Pass the draft as a prop and provide an update callback to the editor.'],
    ['Consistency', 'Avoid competing copies and describe when state should reset as the selected draft changes.'],
  ]),
  question('react-search-races', 'React', 'intermediate', 'A search interface fetches results on each query change. How would you prevent old requests from replacing newer results?', [
    ['Race condition', 'Explain that responses can arrive out of order.'],
    ['Guard', 'Abort older requests or ignore their results using a per-request marker.'],
    ['Lifecycle', 'Describe cleanup and how to keep loading and error state tied to the latest request.'],
  ]),
  question('express-params-body', 'Express', 'foundation', 'How do route parameters, query parameters, and the request body differ in Express?', [
    ['Route parameter', 'Use req.params for values embedded in the route path such as an ID.'],
    ['Query parameter', 'Use req.query for values after the question mark such as a filter.'],
    ['Request body', 'Use req.body for submitted data and mention parsing and validating the input.'],
  ]),
  question('express-middleware-flow', 'Express', 'foundation', 'What does Express middleware do, and when should it call next()?', [
    ['Purpose', 'Describe middleware as a reusable request-processing step.'],
    ['Continuation', 'Explain that next() passes control to the next matching middleware or handler.'],
    ['Response flow', 'Explain when middleware can end the response and give a relevant example.'],
  ]),
  question('express-validation', 'Express', 'foundation', 'An Express endpoint accepts a new report. How would you handle a missing title or an invalid score?', [
    ['Input rules', 'Check required fields, types and permitted values before inserting.'],
    ['Response', 'Return an appropriate client error with an actionable field message.'],
    ['Persistence', 'Save only validated fields and describe a success response.'],
  ]),
  question('express-error-handling', 'Express', 'intermediate', 'How would you keep errors from asynchronous Express handlers consistent across an API?', [
    ['Propagation', 'Pass rejected operations to centralized error handling and account for the Express version.'],
    ['Error classification', 'Distinguish invalid input or missing records from unexpected errors.'],
    ['Safe response', 'Return a consistent response and log useful server-side context without exposing stack traces.'],
  ]),
  question('express-idempotent-create', 'Express', 'intermediate', 'A user retries a report creation after a network timeout. How would you avoid creating the report twice?', [
    ['Request identifier', 'Reuse a client-generated operation identifier across retries.'],
    ['Atomic enforcement', 'Use a database uniqueness constraint or equivalent atomic operation scoped to the user.'],
    ['Retry response', 'Return the existing result for a matching retry and address inconsistent payload reuse.'],
  ]),
  question('mongo-documents', 'MongoDB', 'foundation', 'How are documents and collections organized in MongoDB, and what is the role of _id?', [
    ['Document', 'Describe a document as a record with fields and nested values.'],
    ['Collection', 'Describe a collection as a group of documents.'],
    ['Identity', 'Explain that _id uniquely identifies a document within a collection.'],
  ]),
  question('mongo-basic-query', 'MongoDB', 'foundation', 'How would you find only the completed interviews for one user in MongoDB?', [
    ['User filter', 'Filter on the owner identifier.'],
    ['Completion filter', 'Combine the owner condition with the completed status in the query.'],
    ['Results', 'Describe retrieving the matches and optionally selecting the fields needed by the caller.'],
  ]),
  question('mongo-embed-reference', 'MongoDB', 'foundation', 'When would you embed a practice answer inside an interview document, and when would you use a separate collection?', [
    ['Embedding', 'Use embedding for bounded related data that is read with the parent.'],
    ['Referencing', 'Use references for independently queried, shared or unbounded data.'],
    ['Trade-off', 'Explain how the choice affects queries, updates or document growth.'],
  ]),
  question('mongo-revision-write', 'MongoDB', 'intermediate', 'Two browser tabs save the same interview draft. How could MongoDB reject a stale write without overwriting newer text?', [
    ['Revision', 'Store a revision and send the expected revision with an edit.'],
    ['Atomic update', 'Match the expected revision in the update and increment it with the draft write.'],
    ['Conflict', 'Detect an unmatched update and let the client reload or reconcile the draft.'],
  ]),
  question('mongo-cursor-history', 'MongoDB', 'intermediate', 'How would you paginate a user’s completed interviews when several sessions can have the same completion timestamp?', [
    ['Stable order', 'Sort by completion time and a unique tie-breaker such as _id.'],
    ['Cursor filter', 'Use both sort values from the last item to continue the query.'],
    ['Index fit', 'Explain that the index starts with equality filters and follows with the sort keys.'],
  ]),
];

function selectQuestions(settings) {
  if (!settings) return legacyQuestions;
  const pool = catalog.filter(item => item.difficulty === settings.difficulty);
  if (settings.topic !== 'mixed') {
    return sample(pool.filter(item => item.topic === settings.topic), settings.length);
  }
  return sample(topics.slice(1), settings.length)
    .map(({ value }) => sample(pool.filter(item => item.topic === value), 1)[0]);
}

function sample(items, count) {
  const pool = [...items];
  return Array.from({ length: count }, () => pool.splice(randomInt(pool.length), 1)[0]);
}

function validInterviewSettings({ topic, difficulty, length }) {
  return topics.some(option => option.value === topic) &&
    difficulties.some(option => option.value === difficulty) &&
    lengths.includes(length);
}

module.exports = { catalog, interviewOptions, maxInterviewLength, legacyRubrics, rubricVersion, selectQuestions, validInterviewSettings };
