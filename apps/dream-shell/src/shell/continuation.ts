/* E3：续写逻辑已整文件迁入 `packages/usecase/src/continuation.ts`（用例层），
 * 这里只留一行 re-export shim，保证既有相对 import（含 27 条 continuation.test.ts）零改动。 */
export * from '@novel/usecase';