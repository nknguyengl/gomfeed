/**
 * Words a seller does not use. A Vietnamese sentence says "không gian làm việc", "mã", "điểm tối
 * thiểu", "AI" and so on instead; a code or command is shown under Details or in an advanced fold.
 */
export const TECHNICAL_WORD = /(?<![\p{L}\p{N}_])(workspace|token|slug|IANA|LLM|prompt|ngưỡng|UUID|JSON|API|webhook|cron|backend|proxy|cookie)s?(?![\p{L}\p{N}_])/iu;
