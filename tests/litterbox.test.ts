import { basename } from 'node:path';
import { vi, test, expect } from 'vitest';
import { createReadStream } from 'node:fs';
import { Litterbox, FileLifetime, FileNameLength, acceptedDurations } from '../dist/index.mjs';

const runIntegrationTests = process.env.RUN_INTEGRATION_TESTS === '1';
const lb = new Litterbox();
const testFilePath = './tests/file.png';
const invalidFilePath = '../../../should/not/exist.exe';

test.runIf(runIntegrationTests)('uploads from file path', async () => {
	await expect(lb.uploadFile({ path: testFilePath })).resolves.toContain('https://litter.catbox.moe/');
});

test('throws on invalid file path', async () => {
	await expect(() => lb.uploadFile({ path: invalidFilePath })).rejects.toThrowError(/Invalid file path /);
});

test('throws when file exceeds max size', async () => {
	await expect(() => lb.uploadFile({ path: testFilePath, maxFileBytes: 1 })).rejects.toThrowError(/File exceeds maximum size /);
});

test.runIf(runIntegrationTests)('uploads from file stream', async () => {
	await expect(lb.uploadFileStream({ stream: createReadStream(testFilePath), filename: basename(testFilePath) })).resolves.toContain('https://litter.catbox.moe/');
});

test('throws when stream exceeds max size', async () => {
	await expect(() => lb.uploadFileStream({
		stream: createReadStream(testFilePath),
		filename: basename(testFilePath),
		maxStreamBytes: 1
	})).rejects.toThrowError(/Stream exceeds maximum size /);
});

test('rejects invalid stream chunks without making a request', async () => {
	const originalFetch = global.fetch;
	const mockFetch = vi.fn();
	const stream = (async function* () {
		yield { invalid: true };
	})();
	vi.stubGlobal('fetch', mockFetch as typeof fetch);

	try {
		await expect(lb.uploadFileStream({ stream, filename: 'invalid.bin' })).rejects.toThrow(
			/Invalid stream chunk type/
		);
		expect(mockFetch).not.toHaveBeenCalled();
	} finally {
		vi.stubGlobal('fetch', originalFetch);
	}
});

test.runIf(runIntegrationTests)('uploads with defined string duration', async () => {
	await expect(lb.uploadFile({ path: testFilePath, duration: '1h' })).resolves.toContain('https://litter.catbox.moe/');
	await expect(lb.uploadFile({ path: testFilePath, duration: '12h' })).resolves.toContain('https://litter.catbox.moe/');
	await expect(lb.uploadFile({ path: testFilePath, duration: '24h' })).resolves.toContain('https://litter.catbox.moe/');
	await expect(lb.uploadFile({ path: testFilePath, duration: '72h' })).resolves.toContain('https://litter.catbox.moe/');
});

test.runIf(runIntegrationTests)('uploads with defined enum duration', async () => {
	await expect(lb.uploadFile({ path: testFilePath, duration: FileLifetime.OneHour })).resolves.toContain('https://litter.catbox.moe/');
	await expect(lb.uploadFile({ path: testFilePath, duration: FileLifetime.TwelveHours })).resolves.toContain('https://litter.catbox.moe/');
	await expect(lb.uploadFile({ path: testFilePath, duration: FileLifetime.OneDay })).resolves.toContain('https://litter.catbox.moe/');
	await expect(lb.uploadFile({ path: testFilePath, duration: FileLifetime.ThreeDays })).resolves.toContain('https://litter.catbox.moe/');
});

test.runIf(runIntegrationTests)('uploads with defined enum file name length', async () => {
	await expect(lb.uploadFile({ path: testFilePath, fileNameLength: FileNameLength.Six })).resolves.toHaveLength(36);
	await expect(lb.uploadFile({ path: testFilePath, fileNameLength: FileNameLength.Sixteen })).resolves.toHaveLength(46);
});

test('throws on invalid duration', async () => {
	// @ts-expect-error Intentionally exercise runtime validation of JavaScript input.
	await expect(lb.uploadFile({ path: testFilePath, duration: '36h' })).rejects.toThrowError(/Invalid duration /);
});

test('does not let callers expand the accepted duration values', async () => {
	const durations = acceptedDurations as unknown as string[];
	const originalLength = durations.length;
	const originalFetch = global.fetch;
	const mockFetch = vi.fn().mockResolvedValue(new Response('https://litter.catbox.moe/file.png'));
	vi.stubGlobal('fetch', mockFetch as typeof fetch);

	try {
		const wasMutable = Reflect.set(durations, originalLength, '999d');
		if (wasMutable) {
			// @ts-expect-error Intentionally exercise runtime validation of JavaScript input.
			await expect(lb.uploadFile({ path: testFilePath, duration: '999d' })).resolves.toBe('https://litter.catbox.moe/file.png');
		} else {
			// @ts-expect-error Intentionally exercise runtime validation of JavaScript input.
			await expect(lb.uploadFile({ path: testFilePath, duration: '999d' })).rejects.toThrowError(/Invalid duration /);
		}
		expect(wasMutable).toBe(false);
		expect(mockFetch).not.toHaveBeenCalled();
	} finally {
		if (durations.length > originalLength) {
			durations.length = originalLength;
		}
		vi.stubGlobal('fetch', originalFetch);
	}
});

test('throws on invalid file name length', async () => {
	// @ts-expect-error Intentionally exercise runtime validation of JavaScript input.
	await expect(lb.uploadFile({ path: testFilePath, fileNameLength: 10 })).rejects.toThrowError(/Invalid file name length /);
});

test('retries transient server errors', async () => {
	const retryClient = new Litterbox({
		retryTransientErrors: true
	});
	const originalFetch = global.fetch;
	const mockFetch = vi.fn()
		.mockResolvedValueOnce(new Response('temporary', { status: 503 }))
		.mockResolvedValueOnce(new Response('https://litter.catbox.moe/retried.png', { status: 200 }));

	vi.stubGlobal('fetch', mockFetch as typeof fetch);

	try {
		const stream = (async function* () {
			yield new Uint8Array([1, 2, 3]);
		})();

		await expect(retryClient.uploadFileStream({ stream, filename: 'test.bin' })).resolves.toContain('https://litter.catbox.moe/');
		expect(mockFetch).toHaveBeenCalledTimes(2);
	} finally {
		vi.stubGlobal('fetch', originalFetch);
	}
});

test('request event does not expose raw body', async () => {
	const originalFetch = global.fetch;
	const mockFetch = vi.fn().mockResolvedValue(new Response('https://litter.catbox.moe/safe.png', { status: 200 }));
	let requestSnapshot: unknown;

	lb.once('request', snapshot => {
		requestSnapshot = snapshot;
	});

	vi.stubGlobal('fetch', mockFetch as typeof fetch);

	try {
		const stream = (async function* () {
			yield new Uint8Array([1, 2, 3]);
		})();

		await expect(lb.uploadFileStream({ stream, filename: 'test.bin' })).resolves.toContain('https://litter.catbox.moe/');
		expect(requestSnapshot).toBeTruthy();
		expect(requestSnapshot).toMatchObject({ method: 'POST', hasBody: true });
		expect(requestSnapshot).not.toHaveProperty('body');
	} finally {
		vi.stubGlobal('fetch', originalFetch);
	}
});
