import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeGraphicProps {
  payload: string;
  size?: number;
  label?: string;
}

export const QrCodeGraphic: React.FC<QrCodeGraphicProps> = ({
  payload,
  size = 148,
  label = 'Ticket QR Code',
}) => {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(payload, {
      width: size * 2,
      margin: 1,
      color: { dark: '#121210', light: '#FFFFFF' },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [payload, size]);

  if (!dataUrl) {
    return (
      <div
        style={{ width: size, height: size }}
        className="bg-white border border-[#E6E2DC] flex items-center justify-center text-xs font-mono text-[#5C5852]"
      >
        QR
      </div>
    );
  }

  return (
    <img
      src={dataUrl}
      alt={label}
      width={size}
      height={size}
      className="block border border-[#E6E2DC] bg-white p-1.5"
    />
  );
};
