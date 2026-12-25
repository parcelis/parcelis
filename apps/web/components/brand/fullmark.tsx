import Image from "next/image";

type FullmarkProps = {
  lightClassName: string;
  darkClassName: string;
  priority?: boolean;
};

export function Fullmark({ lightClassName, darkClassName, priority = false }: FullmarkProps) {
  return (
    <>
      <Image
        alt="Parcelis"
        className={lightClassName}
        height={2500}
        priority={priority}
        src="/brand/parcelis-fullmark-light.svg"
        width={9792}
      />
      <Image
        alt="Parcelis"
        className={darkClassName}
        height={2500}
        priority={priority}
        src="/brand/parcelis-fullmark-dark.svg"
        width={9792}
      />
    </>
  );
}
