import { extractKnowledge } from './src/lib/extractor';
extractKnowledge("Test", (type, payload) => console.log(type, payload)).catch(console.error);
