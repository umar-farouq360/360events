import { useEffect } from 'react';
import { useApplicationDocument } from '../api/admin';
import { errorText } from '../api/client';

/** Opening a KYC document is audited and the link expires in two minutes, so it is fetched on request. */
export function KycDocumentLink({ applicationId }: { applicationId: string }) {
  const request = useApplicationDocument();
  const { data, reset } = request;

  useEffect(() => {
    if (data === undefined) return;
    const timer = window.setTimeout(reset, 115_000);
    return () => window.clearTimeout(timer);
  }, [data, reset]);

  if (request.data !== undefined) {
    return (
      <a href={request.data} target="_blank" rel="noreferrer" className="underline font-semibold">
        Open document
      </a>
    );
  }
  return (
    <>
      <button
        type="button"
        disabled={request.isPending}
        onClick={() => request.mutate(applicationId)}
        className="underline cursor-pointer disabled:opacity-45"
      >
        Get document link
      </button>
      {request.error !== null && (
        <span role="alert" className="block text-[#B91C1C]">
          {errorText(request.error)}
        </span>
      )}
    </>
  );
}
