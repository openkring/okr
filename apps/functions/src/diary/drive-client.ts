// apps/functions/src/diary/drive-client.ts
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';

/**
 * Exchange the long-lived refresh token for a short-lived access token.
 *
 * A service account cannot be used here: it has no storage quota and cannot own files, so any
 * upload into My Drive fails with storageQuotaExceeded. The usual escapes — Shared Drives and
 * domain-wide delegation — both require Google Workspace, which this account does not have.
 * Acting as the user through OAuth is the only path that works, and it needs the full `drive`
 * scope because the archive was created outside this app (`drive.file` sees only app-created files).
 */
export async function getDriveAccessToken(
  refreshToken: string,
  clientId: string,
  clientSecret: string,
): Promise<string> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!response.ok) {
    throw new Error(`drive token exchange failed: ${response.status} ${await response.text()}`);
  }
  const json = (await response.json()) as { access_token?: string };
  if (!json.access_token) {
    throw new Error('drive token exchange returned no access_token');
  }
  return json.access_token;
}

/** GET against the Drive v3 API with an access token. `path` starts with a slash, e.g. '/files'. */
export async function driveFetch(
  token: string,
  path: string,
  params: Record<string, string>,
): Promise<Response> {
  const url = `${DRIVE_API}${path}?${new URLSearchParams(params)}`;
  return fetch(url, { headers: { Authorization: `Bearer ${token}` } });
}

const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** A Drive id is `[A-Za-z0-9_-]+`; anything else must never reach a query string. */
export function isDriveId(id: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(id);
}

/** A string literal for a Drive `q` query: backslash and single quote escaped. */
function queryLiteral(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

async function failure(response: Response, what: string): Promise<Error> {
  let message = '';
  try {
    message = ((await response.json()) as { error?: { message?: string } }).error?.message ?? '';
  } catch {
    message = '';
  }
  return new Error(`drive ${what} failed: ${response.status}${message ? ` ${message}` : ''}`);
}

function checkId(id: string, what: string): void {
  if (!isDriveId(id)) throw new Error(`drive ${what}: invalid id`);
}

/** The ids of the non-trashed children of `parentId` with exactly this name. */
export async function driveFindChild(token: string, parentId: string, name: string, kind: 'folder' | 'file'): Promise<string[]> {
  checkId(parentId, 'find');
  const type = kind === 'folder' ? `mimeType = '${FOLDER_MIME}'` : `mimeType != '${FOLDER_MIME}'`;
  const response = await driveFetch(token, '/files', {
    q: `${queryLiteral(parentId)} in parents and name = ${queryLiteral(name)} and ${type} and trashed = false`,
    fields: 'files(id)',
    pageSize: '10',
  });
  if (!response.ok) throw await failure(response, 'find');
  return (((await response.json()) as { files?: { id: string }[] }).files ?? []).map((f) => f.id);
}

/** The non-trashed children of a folder, every page. */
export async function driveListChildren(token: string, parentId: string): Promise<{ id: string; name: string; mimeType: string }[]> {
  checkId(parentId, 'list');
  const result: { id: string; name: string; mimeType: string }[] = [];
  let pageToken = '';
  do {
    const response = await driveFetch(token, '/files', {
      q: `${queryLiteral(parentId)} in parents and trashed = false`,
      fields: 'nextPageToken,files(id,name,mimeType)',
      pageSize: '1000',
      ...(pageToken ? { pageToken } : {}),
    });
    if (!response.ok) throw await failure(response, 'list');
    const page = (await response.json()) as { files?: { id: string; name: string; mimeType: string }[]; nextPageToken?: string };
    result.push(...(page.files ?? []).map(({ id, name, mimeType }) => ({ id, name, mimeType })));
    pageToken = page.nextPageToken ?? '';
  } while (pageToken);
  return result;
}

/** False when the folder is gone or in the trash (a trashed ancestor trashes it too). */
export async function driveFolderAlive(token: string, folderId: string): Promise<boolean> {
  checkId(folderId, 'folder');
  const response = await driveFetch(token, `/files/${folderId}`, { fields: 'id,trashed' });
  if (response.status === 404) return false;
  if (!response.ok) throw await failure(response, 'folder');
  return ((await response.json()) as { trashed?: boolean }).trashed !== true;
}

export async function driveCreateFolder(token: string, name: string, parentId: string): Promise<string> {
  checkId(parentId, 'create folder');
  const response = await fetch(`${DRIVE_API}/files?fields=id`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, parents: [parentId], mimeType: FOLDER_MIME }),
  });
  if (!response.ok) throw await failure(response, 'create folder');
  return ((await response.json()) as { id: string }).id;
}

export async function driveDownloadText(token: string, fileId: string): Promise<string> {
  checkId(fileId, 'download');
  const response = await fetch(`${DRIVE_API}/files/${fileId}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw await failure(response, 'download');
  return response.text();
}

/** Creates (`parentId` + `name`) or overwrites (`fileId`) a markdown file; returns its id. */
export async function driveUploadText(
  token: string,
  target: { fileId: string } | { parentId: string; name: string },
  text: string,
): Promise<string> {
  const isUpdate = 'fileId' in target;
  checkId(isUpdate ? target.fileId : target.parentId, 'upload');
  const metadata = isUpdate ? {} : { name: target.name, parents: [target.parentId], mimeType: 'text/markdown' };
  const boundary = `okr-diary-${Date.now().toString(36)}`;
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n${text}\r\n--${boundary}--`;
  const url = `${UPLOAD_API}/files${isUpdate ? `/${target.fileId}` : ''}?uploadType=multipart&fields=id`;
  const response = await fetch(url, {
    method: isUpdate ? 'PATCH' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!response.ok) throw await failure(response, 'upload');
  return ((await response.json()) as { id: string }).id;
}
