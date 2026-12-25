import Image from "next/image";

export function Lettermark() {
  return (
    <>
      <Image
        alt="Parcelis"
        className="h-full w-full object-cover dark:hidden"
        height={1042}
        src="/brand/parcelis-lettermark-light.svg"
        width={730}
      />
      <Image
        alt="Parcelis"
        className="hidden h-full w-full object-cover dark:block"
        height={1042}
        src="/brand/parcelis-lettermark-dark.svg"
        width={730}
      />
    </>
  );
}
