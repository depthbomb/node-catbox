import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { vi, test, expect, afterEach } from 'vitest';
import { Catbox, Litterbox } from '../dist/index.mjs';
import { postForm } from '../src/request';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

test.each([500, 502, 503, 504, 408, 425, 429])('does not repeat album creation after HTTP %i by default', async status => {
	const fetch = vi.fn(async () => new Response('Ambiguous failure', {
		status
	}));
	vi.stubGlobal('fetch', fetch);

	await expect(new Catbox().createAlbum({
		title:       'Album',
		description: 'Description'
	})).rejects.toThrow(`HTTP ${status}`);
	expect(fetch).toHaveBeenCalledTimes(1);
});

test('does not repeat a Litterbox upload by default', async () => {
	const fetch = vi.fn(async () => new Response('Ambiguous failure', {
		status: 502
	}));
	vi.stubGlobal('fetch', fetch);

	await expect(new Litterbox().uploadFile({
		path: './tests/file.png'
	})).rejects.toThrow('HTTP 502');
	expect(fetch).toHaveBeenCalledTimes(1);
});

test.each(['2', 'Sat, 05 Sep 2026 12:00:02 GMT'])('honors Retry-After %s before retrying', async retryAfter => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-09-05T12:00:00Z'));
	const fetch = vi.fn().mockResolvedValueOnce(new Response('Wait', {
		status: 429,
		headers: {
			'Retry-After': retryAfter
		}
	})).mockResolvedValueOnce(new Response('https://files.catbox.moe/file.png'));
	vi.stubGlobal('fetch', fetch);
	const client = new Catbox(undefined, {
		retryTransientErrors: true
	});
	const upload = client.uploadURL({
		url: 'https://example.com/file.png'
	});
	await vi.advanceTimersByTimeAsync(1999);
	expect(fetch).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1);
	await expect(upload).resolves.toBe('https://files.catbox.moe/file.png');
	expect(fetch).toHaveBeenCalledTimes(2);
});

test.each(['invalid', '-1', '1.5', '0', 'Fri, 04 Sep 2026 12:00:00 GMT'])('uses backoff for Retry-After %s', async retryAfter => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-09-05T12:00:00Z'));
	const fetch = vi.fn().mockResolvedValueOnce(new Response('Wait', {
		status: 503,
		headers: {
			'Retry-After': retryAfter
		}
	})).mockResolvedValueOnce(new Response('https://files.catbox.moe/file.png'));
	vi.stubGlobal('fetch', fetch);
	const client = new Catbox(undefined, {
		retryTransientErrors: true
	});
	const upload = client.uploadURL({
		url: 'https://example.com/file.png'
	});
	await vi.advanceTimersByTimeAsync(499);
	expect(fetch).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1);
	await expect(upload).resolves.toBe('https://files.catbox.moe/file.png');
});

test('rejects an excessive Retry-After without retrying early', async () => {
	const cancel = vi.fn();
	const fetch  = vi.fn(async () => new Response(new ReadableStream({
		cancel
	}), {
		status: 503,
		headers: {
			'Retry-After': '999999999999999999999'
		}
	}));
	vi.stubGlobal('fetch', fetch);
	const client = new Catbox(undefined, {
		retryTransientErrors: true
	});
	await expect(client.uploadURL({
		url: 'https://example.com/file.png'
	})).rejects.toThrow('Retry-After exceeds');
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(cancel).toHaveBeenCalledTimes(1);
});

test('does not forward multipart uploads across an HTTP redirect', async () => {
	let receivedRequests = 0;
	const destination = createServer((request, response) => {
		receivedRequests++;
		request.resume();
		request.on('end', () => response.end('received'));
	});
	const redirect = createServer((_request, response) => {
		const destinationPort = (destination.address() as AddressInfo).port;
		response.writeHead(307, {
			Location: `http://127.0.0.1:${destinationPort}/collect`
		});
		response.end();
	});

	await new Promise<void>(resolve => destination.listen(0, '127.0.0.1', resolve));
	await new Promise<void>(resolve => redirect.listen(0, '127.0.0.1', resolve));
	const redirectPort = (redirect.address() as AddressInfo).port;
	const data         = new FormData();
	data.set('userhash', 'sensitive-account-token');

	try {
		await expect(postForm({
			endpoint: `http://127.0.0.1:${redirectPort}/api`,
			data,
			timeoutMs: 1_000,
			onRequest: () => undefined,
			onResponse: () => undefined
		})).rejects.toThrow();
		expect(receivedRequests).toBe(0);
	} finally {
		redirect.close();
		destination.close();
	}
});

test('does not block a retry on a stalled response-body cancellation', async () => {
	vi.useFakeTimers();
	const cancellation = Promise.withResolvers<void>();
	const cancelStarted = Promise.withResolvers<void>();
	const fetch = vi.fn()
		.mockResolvedValueOnce(new Response(new ReadableStream({
			cancel() {
				cancelStarted.resolve();
				return cancellation.promise;
			}
		}), { status: 503 }))
		.mockResolvedValueOnce(new Response('https://files.catbox.moe/retried.png'));
	vi.stubGlobal('fetch', fetch);
	const client = new Catbox(undefined, {
		retryTransientErrors: true
	});
	const upload = client.uploadURL({
		url: 'https://example.com/file.png'
	});

	try {
		await cancelStarted.promise;
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(500);
		expect(fetch).toHaveBeenCalledTimes(2);
	} finally {
		cancellation.resolve();
		await vi.advanceTimersByTimeAsync(500);
		await upload.catch(() => undefined);
	}
});

test('rejects oversized responses even when body cancellation stalls', async () => {
	const cancellation = Promise.withResolvers<void>();
	const cancelStarted = Promise.withResolvers<void>();
	const fetch = vi.fn(async () => new Response(new ReadableStream({
		start(controller) {
			controller.enqueue(new Uint8Array([1, 2]));
		},
		cancel() {
			cancelStarted.resolve();
			return cancellation.promise;
		}
	})));
	vi.stubGlobal('fetch', fetch);
	const upload = postForm({
		endpoint: 'https://catbox.moe/api',
		data: new FormData(),
		timeoutMs: 1_000,
		maxResponseBytes: 1,
		onRequest: () => undefined,
		onResponse: () => undefined
	});
	let timeout: ReturnType<typeof setTimeout> | undefined;

	try {
		await cancelStarted.promise;
		const outcome = await Promise.race([
			upload.then(
				() => ({ status: 'resolved' }),
				error => ({ error })
			),
			new Promise<{ status: 'pending' }>(resolve => {
				timeout = setTimeout(() => resolve({ status: 'pending' }), 50);
			})
		]);
		expect(outcome).toMatchObject({
			error: expect.objectContaining({
				message: expect.stringMatching(/Response exceeds maximum size/)
			})
		});
	} finally {
		clearTimeout(timeout);
		cancellation.resolve();
		await upload.catch(() => undefined);
	}
});
