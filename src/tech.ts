/**
 * Technology names and how job ads write them.
 * Order does not matter; every pattern is tested against the raw text.
 */
const TECH: Record<string, RegExp> = {
  JavaScript: /\bjavascript\b|\bES6\+?/i,
  TypeScript: /\btypescript\b/i,
  HTML: /\bhtml5?\b/i,
  CSS: /\bcss3?\b/i,
  React: /\breact(?:\.?\s?js)?\b(?!\s*native)/i,
  'React Native': /\breact[\s-]*native\b/i,
  'Next.js': /\bnext\.?\s?js\b/i,
  'Vue.js': /\bvue(?:\.?\s?js)?\b/i,
  Angular: /\bangular(?:\.?\s?js)?\b/i,
  Svelte: /\bsvelte\b/i,
  Redux: /\bredux\b/i,
  Vuex: /\bvuex\b/i,
  Vuetify: /\bvuetify\b/i,
  'Tailwind CSS': /\btailwind\b/i,
  Bootstrap: /\bbootstrap(?:\s?css|\s?[345])\b|\bBootstrap\b/,
  'Node.js': /\bnode(?:\.?\s?js)?\b/i,
  NestJS: /\bnest\.?\s?js\b/i,
  'Express.js': /\bexpress\.?\s?js\b|\bExpress\b/,
  Strapi: /\bstrapi\b/i,
  GraphQL: /\bgraphql\b/i,
  'REST APIs': /\brest(?:ful)?[\s-]*(?:apis?|services?|endpoints?)\b|\bREST\b/,
  PostgreSQL: /\bpostgre(?:s|sql)?\b/i,
  MySQL: /\bmysql\b/i,
  SQL: /\bsql\b/i,
  MongoDB: /\bmongo(?:db)?\b/i,
  DynamoDB: /\bdynamo\s?db\b/i,
  Redis: /\bredis\b/i,
  TypeORM: /\btypeorm\b/i,
  Prisma: /\bprisma\b/i,
  AWS: /\baws\b|\bamazon web services\b/i,
  'AWS Lambda': /\blambda\b/i,
  'Amazon S3': /\bS3\b/,
  'Amazon SQS': /\bSQS\b/,
  'Amazon SES': /\bSES\b/,
  'Serverless Framework': /\bserverless\b/i,
  Azure: /\bazure\b/i,
  GCP: /\bgcp\b|\bgoogle cloud\b/i,
  Docker: /\bdocker\b/i,
  Kubernetes: /\bkubernetes\b|\bk8s\b/i,
  Terraform: /\bterraform\b/i,
  'CI/CD': /\bci\s?\/\s?cd\b/i,
  WebSockets: /\bweb\s?sockets?\b/i,
  'Message queues': /\bmessage (?:queues?|brokers?)\b|\brabbitmq\b/i,
  Kafka: /\bkafka\b/i,
  Microservices: /\bmicro-?services?\b/i,
  Git: /\bgit\b/i,
  Jest: /\bjest\b/i,
  Cypress: /\bcypress\b/i,
  Playwright: /\bplaywright\b/i,
  Python: /\bpython\b/i,
  Django: /\bdjango\b/i,
  Java: /\bjava\b/i,
  Kotlin: /\bkotlin\b/i,
  Go: /\bgolang\b|\bGo\b(?=\s*[,/)]|\s+(?:developer|engineer)\b)/,
  Rust: /\bRust\b/,
  Ruby: /\bruby\b/i,
  PHP: /\bphp\b|\blaravel\b/i,
  '.NET': /\.net\b|\bC#/i,
  'OpenAI API': /\bopen\s?ai\b/i,
  Whisper: /\bWhisper\b/,
  LLMs: /\bLLMs?\b|\blarge language models?\b/i,
  'Prompt engineering': /\bprompt(?:\s+|-)(?:engineering|design)\b/i,
  'AI agents': /\bagentic\b|\bAI agents?\b/i,
  'Claude Code': /\bclaude(?:\s+code)?\b/i,
  Cursor: /\bCursor\b/,
  RAG: /\bRAG\b|\bretrieval[\s-]augmented\b/i,
};

export const TECH_NAMES = Object.keys(TECH);

const GROUPS: Record<string, string[]> = {
  Languages: ['JavaScript', 'TypeScript', 'HTML', 'CSS', 'SQL', 'Python', 'Java', 'Kotlin', 'Go', 'Rust', 'Ruby', 'PHP', '.NET'],
  'Front end': ['React', 'React Native', 'Next.js', 'Vue.js', 'Angular', 'Svelte', 'Redux', 'Vuex', 'Vuetify', 'Tailwind CSS', 'Bootstrap'],
  Databases: ['PostgreSQL', 'MySQL', 'MongoDB', 'DynamoDB', 'Redis'],
  Cloud: ['AWS', 'AWS Lambda', 'Amazon S3', 'Amazon SQS', 'Amazon SES', 'Serverless Framework', 'Azure', 'GCP', 'Docker', 'Kubernetes', 'Terraform', 'CI/CD', 'Git'],
  'AI engineering': ['OpenAI API', 'Whisper', 'LLMs', 'Prompt engineering', 'AI agents', 'Claude Code', 'Cursor', 'RAG'],
  Testing: ['Jest', 'Cypress', 'Playwright'],
};

/** The resume heading a technology belongs under. */
export const groupOf = (name: string) => Object.keys(GROUPS).find((g) => GROUPS[g]!.includes(name)) ?? 'Back end';

export function findTech(text: string): Set<string> {
  const found = new Set<string>();
  for (const [name, pattern] of Object.entries(TECH)) if (pattern.test(text)) found.add(name);
  return found;
}
