import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { getProfile } from '@/lib/data/store';
import { createServerSupabaseClient } from '@/lib/supabase/server';

const STORAGE_PUBLIC_PATH = '/storage/v1/object/public/portfolio/';

function getDownloadHeaders(filename: string, size: number): HeadersInit {
  const asciiFilename = filename.replace(/[^\x20-\x7e]|["\\;]/g, '_');
  const encodedFilename = encodeURIComponent(filename).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );

  return {
    'Content-Disposition': `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodedFilename}`,
    'Content-Length': String(size),
    'Content-Type': 'application/pdf',
    'X-Content-Type-Options': 'nosniff',
  };
}

function getFilenameFromStoragePath(objectPath: string): string {
  const filename = objectPath.split('/').pop() || 'Gokul_Resume.pdf';
  return /^[\da-f-]{36}\.pdf$/i.test(filename) ? 'Gokul_Resume.pdf' : filename;
}

export async function GET() {
  try {
    const profile = await getProfile();
    let resumeUrl: URL;
    try {
      resumeUrl = new URL(profile.resume_url, 'http://portfolio.local');
    } catch {
      return NextResponse.json({ error: 'Resume URL is invalid' }, { status: 400 });
    }

    if (resumeUrl.origin === 'http://portfolio.local') {
      const decodedPath = decodeURIComponent(resumeUrl.pathname);
      const publicDirectory = path.resolve(process.cwd(), 'public');
      const filePath = path.resolve(publicDirectory, `.${decodedPath}`);
      const relativePath = path.relative(publicDirectory, filePath);
      const isInsidePublicDirectory =
        relativePath !== '..' &&
        !relativePath.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativePath);

      if (!isInsidePublicDirectory) {
        return NextResponse.json({ error: 'Resume file was not found' }, { status: 404 });
      }

      const file = await readFile(filePath);
      const filename = path.basename(filePath);
      return new NextResponse(new Uint8Array(file), {
        headers: getDownloadHeaders(filename, file.byteLength),
      });
    }

    const supabase = createServerSupabaseClient();
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (!supabase || !supabaseUrl || resumeUrl.origin !== new URL(supabaseUrl).origin) {
      return NextResponse.json(
        { error: 'Downloads with a custom external resume URL are not supported' },
        { status: 400 }
      );
    }

    const markerIndex = resumeUrl.pathname.indexOf(STORAGE_PUBLIC_PATH);
    if (markerIndex === -1) {
      return NextResponse.json({ error: 'Resume file was not found in storage' }, { status: 404 });
    }

    const encodedObjectPath = resumeUrl.pathname.slice(markerIndex + STORAGE_PUBLIC_PATH.length);
    const objectPath = decodeURIComponent(encodedObjectPath);
    if (
      !objectPath ||
      objectPath.split('/').some((segment) => !segment || segment === '.' || segment === '..')
    ) {
      return NextResponse.json({ error: 'Resume file path is invalid' }, { status: 400 });
    }

    const { data: file, error } = await supabase.storage.from('portfolio').download(objectPath);
    if (error || !file) {
      console.error('Resume download error:', error);
      return NextResponse.json({ error: 'Could not download resume' }, { status: 502 });
    }

    const buffer = new Uint8Array(await file.arrayBuffer());
    return new NextResponse(buffer, {
      headers: getDownloadHeaders(getFilenameFromStoragePath(objectPath), buffer.byteLength),
    });
  } catch (error) {
    console.error('Resume download error:', error);
    return NextResponse.json({ error: 'Failed to download resume' }, { status: 500 });
  }
}
