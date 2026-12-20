import { assertFileSizeWithinLimit, runWithCleanup, streamToBlobWithSizeLimit } from '../src/utils';
import { vi, test, expect, describe } from 'vitest';

describe('runWithCleanup', () => {
	test('preserves a successful remote result when local cleanup fails', async () => {
		const cleanupError = new Error('cleanup failed');
		const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);

		try {
			await expect(runWithCleanup(
				async () => 'https://files.catbox.moe/success.png',
				async () => { throw cleanupError; }
			)).resolves.toBe('https://files.catbox.moe/success.png');
			expect(warning).toHaveBeenCalledOnce();
			const emittedWarning = warning.mock.calls[0]?.[0];
			expect(emittedWarning).toMatchObject({
				message: 'Failed to clean up temporary upload files',
				code: 'NODE_CATBOX_TEMP_CLEANUP_FAILED',
				cause: cleanupError
			});
		} finally {
			warning.mockRestore();
		}
	});

	test('reports both the operation and cleanup errors', async () => {
		const operationError = new Error('operation failed');
		const cleanupError = new Error('cleanup failed');

		const result = runWithCleanup(
			async () => { throw operationError; },
			async () => { throw cleanupError; }
		);

		await expect(result).rejects.toMatchObject({
			errors: [operationError, cleanupError]
		});
	});
});

test('rejects byte limits that cannot be represented safely', async () => {
	const maxBytes = Number.MAX_SAFE_INTEGER + 1;
	const fileError = await assertFileSizeWithinLimit('./tests/file.png', maxBytes).then(
		() => null,
		error => error
	);
	let streamCleanup: (() => Promise<void>) | undefined;
	const streamError = await streamToBlobWithSizeLimit((async function* () {})(), maxBytes).then(
		({ cleanup }) => {
			streamCleanup = cleanup;
			return null;
		},
		error => error
	);
	await streamCleanup?.();

	expect(fileError).toBeInstanceOf(Error);
	expect((fileError as Error | null)?.message).toMatch(/Invalid max file size/);
	expect(streamError).toBeInstanceOf(Error);
	expect((streamError as Error | null)?.message).toMatch(/Invalid max stream size/);
});
