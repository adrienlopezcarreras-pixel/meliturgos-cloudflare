import { createHash } from 'node:crypto';

async function verifyOnce({
  url, apiToken, expectedBytes, expectedSha, fetchImpl = fetch,
}) {
  const response = await fetchImpl(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(180_000),
    headers: { authorization: 'Bearer ' + apiToken, 'accept-encoding': 'identity' },
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error('BACKUP_R2_DOWNLOAD_HTTP_' + response.status);
  }

  const hash = createHash('sha256');
  let downloadedBytes = 0;
  for await (const chunk of response.body) {
    downloadedBytes += chunk.byteLength;
    if (downloadedBytes > expectedBytes) break;
    hash.update(chunk);
  }
  const downloadedSha = hash.digest('hex');
  if (downloadedBytes !== expectedBytes || downloadedSha !== expectedSha) {
    throw new Error(`BACKUP_R2_ROUNDTRIP_MISMATCH:expected_bytes=${expectedBytes}:downloaded_bytes=${downloadedBytes}`);
  }
}

export async function verifyR2Roundtrip(options) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await verifyOnce(options);
      return;
    } catch (error) {
      const transient = error instanceof TypeError ||
        ['AbortError', 'TimeoutError'].includes(error?.name) ||
        /^BACKUP_R2_DOWNLOAD_HTTP_(429|500|502|503|504|520|522|524)$/.test(error?.message);
      if (!transient || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
}
