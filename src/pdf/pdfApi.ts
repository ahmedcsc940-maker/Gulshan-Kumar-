import { getAuthToken } from '../lib/api';

export interface PdfProcessResult {
  token: string;
  downloadUrl: string;
  fileName: string;
  originalSize: number;
  outputSize: number;
  pageCount?: number;
  imageCount?: number;
  partCount?: number;
  mergedFileCount?: number;
  rotatedPageCount?: number;
  savedBytes?: number;
  savedPercent?: number;
  dpi?: number;
  angle?: number;
  level?: string;
  targetSize?: string;
  encryption?: string;
  previews?: Array<{ pageNumber: number; url: string }>;
  expiresAt: string;
}

export interface PdfInspectResult {
  fileName: string;
  fileSize: number;
  pageCount: number;
  isEncrypted: boolean;
  pages: Array<{ pageNumber: number; widthPt: number; heightPt: number }>;
}

export interface EditorRenderResult {
  sessionToken: string;
  fileName: string;
  fileSize: number;
  pageCount: number;
  previewedPages: number;
  pages: Array<{
    pageNumber: number;
    widthPt: number;
    heightPt: number;
    previewUrl: string | null;
  }>;
}

export interface UploadProgressState {
  phase: 'idle' | 'uploading' | 'processing' | 'done';
  percent: number;
}

/**
 * Uploads multipart FormData with real XMLHttpRequest upload progress events,
 * transitioning cleanly into the server processing state once bytes finish uploading.
 */
export function postFormWithProgress<T>(
  url: string,
  formData: FormData,
  onProgress?: (state: UploadProgressState) => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.withCredentials = true;
    const token = getAuthToken();
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    xhr.upload.onprogress = (evt) => {
      if (!evt.lengthComputable) return;
      const uploadPct = Math.min(85, Math.round((evt.loaded / evt.total) * 85));
      onProgress?.({
        phase: uploadPct >= 85 ? 'processing' : 'uploading',
        percent: uploadPct,
      });
    };

    xhr.upload.onload = () => {
      onProgress?.({ phase: 'processing', percent: 90 });
    };

    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }

      if (xhr.status >= 200 && xhr.status < 300 && data) {
        onProgress?.({ phase: 'done', percent: 100 });
        resolve(data as T);
      } else {
        const msg =
          data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
            ? (data as { error: string }).error
            : `Processing failed (HTTP ${xhr.status})`;
        reject(new Error(msg));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading file. Please try again.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('Server processing timed out. Try a smaller file or lower DPI.'));
    };

    xhr.timeout = 120_000;
    onProgress?.({ phase: 'uploading', percent: 5 });
    xhr.send(formData);
  });
}

export async function inspectPdfFile(file: File): Promise<PdfInspectResult> {
  const fd = new FormData();
  fd.append('file', file);
  return postFormWithProgress<PdfInspectResult>('/api/pdf/inspect', fd);
}

export async function deleteTempOutput(token: string): Promise<void> {
  const headers: Record<string, string> = {};
  const authToken = getAuthToken();
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  await fetch(`/api/pdf/download/${encodeURIComponent(token)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers,
  });
}

export function triggerFileDownload(downloadUrl: string, fileName: string) {
  const headers: Record<string, string> = {};
  const authToken = getAuthToken();
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  void fetch(downloadUrl, { credentials: 'include', headers })
    .then(async (res) => {
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = fileName;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(objUrl), 30_000);
    })
    .catch(() => {
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = fileName;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    });
}
