const { randomInt } = require('node:crypto');
const { catalog } = require('./interviewCatalog');

const modes = new Set(['technical', 'behavioral', 'system-design']);

const otherQuestions = [
  { key: 'behavior-challenge', prompt: 'Tell me about a challenging project you worked on.' },
  { key: 'behavior-team-conflict', prompt: 'Describe a time you faced conflict in a team.' },
  { key: 'behavior-deadline', prompt: 'How do you handle tight deadlines?' },
  { key: 'behavior-failure', prompt: 'Tell me about a time you failed and what you learned.' },
  { key: 'behavior-hiring', prompt: 'Why should we hire you for this role?' },
  { key: 'behavior-learning', prompt: 'How do you stay updated with new technologies?' },
  { key: 'behavior-accomplishment', prompt: 'Describe your biggest career accomplishment.' },
].map(question => ({ ...question, mode: 'behavioral' }));

const designQuestions = [
  { key: 'design-feed', prompt: 'Design a social media feed.' },
  { key: 'design-shortener', prompt: 'Design a URL shortener.' },
  { key: 'design-recommendations', prompt: 'Design a video recommendation engine.' },
  { key: 'design-chat', prompt: 'Design a chat application.' },
  { key: 'design-blog', prompt: 'How would you scale a blog platform?' },
  { key: 'design-rate-limit', prompt: 'Design a rate limiter for API endpoints.' },
].map(question => ({ ...question, mode: 'system-design' }));

const questions = [...catalog.map(question => ({ ...question, mode: 'technical' })), ...otherQuestions, ...designQuestions];

function randomQuestion(mode, exclude) {
  const choices = questions.filter(question => question.mode === mode && question.key !== exclude && question.prompt !== exclude);
  const { key, prompt } = choices[randomInt(choices.length)];
  return { key, prompt };
}

function findQuestion(key) {
  return questions.find(question => question.key === key);
}

module.exports = { modes, randomQuestion, findQuestion };
