import appIconUrl from '../../../resources/icon-96.png';

interface Props {
  className?: string;
  size?: number;
}

export function AppIcon({ className, size = 16 }: Props) {
  return (
    <img
      src={appIconUrl}
      className={className}
      width={size}
      height={size}
      alt=""
      draggable={false}
    />
  );
}
