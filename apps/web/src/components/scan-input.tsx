import { CameraOutlined, ScanOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Input, Modal, Typography, type InputRef } from 'antd';
import { useEffect, useRef, useState } from 'react';

// Escaneo (📦 › 4. Códigos de barras y escaneo). El lector USB escribe como un teclado y termina
// con Enter: alcanza con un campo enfocado. La cámara usa `BarcodeDetector` del navegador y, si no
// está (Firefox, Safari viejo), ZXing, que se carga recién cuando hace falta.

interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
interface BarcodeDetectorClass {
  new (options: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats(): Promise<string[]>;
}

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'itf', 'data_matrix', 'qr_code'];
/** La misma lectura dentro de este lapso es el mismo código todavía frente a la cámara. */
const REPEAT_MS = 1500;

/** Arranca la cámara trasera y llama a `onCode` con cada lectura; devuelve cómo pararla. */
async function startCamera(
  video: HTMLVideoElement,
  onCode: (code: string) => void,
): Promise<() => void> {
  const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorClass })
    .BarcodeDetector;
  const supported = Detector ? await Detector.getSupportedFormats() : [];
  const formats = FORMATS.filter((f) => supported.includes(f));
  if (Detector && formats.length > 0) {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
    });
    video.srcObject = stream;
    await video.play();
    const detector = new Detector({ formats });
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try {
        const [first] = await detector.detect(video);
        if (first) onCode(first.rawValue);
      } catch {
        // Un cuadro que no se pudo leer: se prueba con el siguiente.
      }
      setTimeout(() => void tick(), 200);
    };
    void tick();
    return () => {
      stopped = true;
      for (const track of stream.getTracks()) track.stop();
      video.srcObject = null;
    };
  }
  const { BrowserMultiFormatReader } = await import('@zxing/browser');
  const reader = new BrowserMultiFormatReader();
  const controls = await reader.decodeFromConstraints(
    { video: { facingMode: 'environment' } },
    video,
    (result) => {
      if (result) onCode(result.getText());
    },
  );
  return () => {
    controls.stop();
  };
}

function CameraScanner({
  onScan,
  onClose,
}: {
  onScan: (code: string) => void;
  onClose: () => void;
}) {
  // Ref con estado: el video vive en el portal del Modal y puede montarse después del efecto.
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const onScanRef = useRef(onScan);
  useEffect(() => {
    onScanRef.current = onScan;
  });

  useEffect(() => {
    if (!video) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    let previous = { code: '', at: 0 };
    startCamera(video, (code) => {
      const now = Date.now();
      if (code === previous.code && now - previous.at < REPEAT_MS) return;
      previous = { code, at: now };
      setLast(code);
      onScanRef.current(code);
    })
      .then((s) => {
        if (cancelled) s();
        else stop = s;
      })
      .catch((err: unknown) => {
        setError(
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'No hay permiso para usar la cámara: habilitalo en el navegador.'
            : 'No se pudo abrir la cámara de este dispositivo.',
        );
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [video]);

  return (
    <Modal open title="Escanear con la cámara" onCancel={onClose} footer={null} destroyOnHidden>
      <Flex vertical gap="small">
        {error ? (
          <Alert type="error" showIcon title={error} />
        ) : (
          <video
            ref={setVideo}
            muted
            playsInline
            aria-label="Vista de la cámara"
            style={{ width: '100%', borderRadius: 8, background: '#000' }}
          />
        )}
        <Typography.Text type="secondary">
          {last ? `Última lectura: ${last}` : 'Apuntá al código; cada lectura se suma.'}
        </Typography.Text>
      </Flex>
    </Modal>
  );
}

/** Campo de escaneo: lector USB (Enter) o cámara. Cada lectura llama a `onScan`. */
export function ScanInput({
  onScan,
  disabled = false,
  placeholder = 'Escaneá o escribí un código y Enter',
}: {
  onScan: (code: string) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [value, setValue] = useState('');
  const [camera, setCamera] = useState(false);
  const inputRef = useRef<InputRef>(null);
  return (
    <Flex gap="small">
      <Input
        ref={inputRef}
        autoFocus
        allowClear
        disabled={disabled}
        value={value}
        prefix={<ScanOutlined />}
        placeholder={placeholder}
        aria-label="Código a escanear"
        autoComplete="off"
        onChange={(e) => {
          setValue(e.target.value);
        }}
        onPressEnter={() => {
          const code = value.trim();
          setValue('');
          if (code) onScan(code);
        }}
      />
      <Button
        icon={<CameraOutlined />}
        disabled={disabled}
        onClick={() => {
          setCamera(true);
        }}
        aria-label="Cámara"
      >
        Cámara
      </Button>
      {camera && (
        <CameraScanner
          onScan={onScan}
          onClose={() => {
            setCamera(false);
            inputRef.current?.focus();
          }}
        />
      )}
    </Flex>
  );
}
