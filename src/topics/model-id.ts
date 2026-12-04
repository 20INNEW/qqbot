/**
 * The topic classifier's model label (#530): DeepSeek V4.1 Flash. The value is the stored label on existing rows, kept
 * as it is although the model now runs on official DeepSeek (`deepseek-flash`, #988). Its own file so the group Worker
 * (src/topics/cloud-classify.ts) can import it without the sqlite store.
 */
export const TOPIC_CLASSIFIER_MODEL = 'deepseek/deepseek-v4.1-flash';
