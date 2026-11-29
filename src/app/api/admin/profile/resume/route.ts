import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { verifyAdminSession } from '@/lib/auth';
import { updateProfile } from '@/lib/data/store';
import { isSupabaseConfigured } from '@/lib/supabase/client';
import { createServerSupabaseClient } from '@/lib/supabase/server';

const MAX_RESUME_SIZE = 10 * 1024 * 1024;

function getSafeFilename(filename: string): string {
  const basename = filename.replaceAll('\\', '/').split('/').pop() ?? '';
  const safeFilename = basename
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_')
    .trim();

  if (!safeFilename || safeFilename === '.' || safeFilename === '..') return 'resume.pdf';
  return safeFilename.toLowerCase().endsWith('.pdf') ? safeFilename : `${safeFilename}.pdf`;
}

export async function POST(req: NextRequest) {
  const isAuth = await verifyAdminSession();
  if (!isAuth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get('resume');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Choose a PDF resume to upload' }, { status: 400 });
    }
    if (file.type !== 'application/pdf' || file.size === 0 || file.size > MAX_RESUME_SIZE) {
      return NextResponse.json(
        { error: 'Resume must be a non-empty PDF no larger than 10 MB' },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return NextResponse.json({ error: 'The uploaded file is not a valid PDF' }, { status: 400 });
    }

    const filename = getSafeFilename(file.name);
    const supabase = createServerSupabaseClient();
    let resumeUrl = `/resume/${encodeURIComponent(filename)}`;

    if (isSupabaseConfigured) {
      if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !supabase) {
        return NextResponse.json(
          { error: 'Resume uploads require SUPABASE_SERVICE_ROLE_KEY to be configured' },
          { status: 503 }
        );
      }

      const storagePath = `resume/${randomUUID()}/${filename}`;
      const { error: uploadError } = await supabase.storage
        .from('portfolio')
        .upload(storagePath, buffer, {
          cacheControl: '3600',
          contentType: 'application/pdf',
          upsert: false,
        });

      if (uploadError) {
        console.error('Resume storage upload error:', uploadError);
        return NextResponse.json({ error: 'Could not upload resume to storage' }, { status: 500 });
      }

      resumeUrl = supabase.storage.from('portfolio').getPublicUrl(storagePath).data.publicUrl;
      const { data: updatedProfile, error: profileError } = await supabase
        .from('profiles')
        .update({ resume_url: resumeUrl, updated_at: new Date().toISOString() })
        .eq('id', 'gokul-chandel-profile')
        .select('id')
        .single();

      if (profileError || !updatedProfile) {
        console.error('Resume profile update error:', profileError);
        const { error: cleanupError } = await supabase.storage.from('portfolio').remove([storagePath]);
        if (cleanupError) {
          console.error('Resume storage cleanup error:', cleanupError);
        }
        return NextResponse.json({ error: 'Resume uploaded but profile could not be updated' }, { status: 500 });
      }
    } else {
      const resumePath = path.join(process.cwd(), 'public', 'resume', filename);
      await mkdir(path.dirname(resumePath), { recursive: true });
      await writeFile(resumePath, buffer);
      await updateProfile({ resume_url: resumeUrl });
    }

    revalidatePath('/', 'layout');
    return NextResponse.json({ resume_url: resumeUrl });
  } catch (error) {
    console.error('Resume upload error:', error);
    return NextResponse.json({ error: 'Failed to upload resume' }, { status: 500 });
  }
}
