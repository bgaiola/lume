import { saveFile, t } from '@lume/ui';
import { useMutation } from '@tanstack/react-query';

import { problemWords } from './words';

import { accountRequest } from '@/lib/account';

/** Everything the service keeps about somebody or about a company, in one file. */
export function DownloadData({
  path,
  fileName,
  label,
}: {
  path: string;
  fileName: string;
  label: string;
}): JSX.Element {
  const download = useMutation({
    mutationFn: () => accountRequest<unknown>(path),
    onSuccess: (data) =>
      saveFile(
        new Blob([JSON.stringify(data, null, 2)]),
        `${fileName}-${new Date().toISOString().slice(0, 10)}.json`,
      ),
  });
  return (
    <div>
      <button
        type="button"
        className="action-secondary"
        disabled={download.isPending}
        onClick={() => download.mutate()}
      >
        {download.isPending ? t('Preparando…') : label}
      </button>
      {download.error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {problemWords(download.error)}
        </p>
      )}
    </div>
  );
}
