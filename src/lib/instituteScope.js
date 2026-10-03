import { connectToDatabase } from '@/lib/mongodb';
import InstituteData from '@/models/InstituteData';
import { getSession, requireSession } from '@/lib/session';

/**
 * Resolves the target Institute document.
 * 1. Checks if a valid session exists with an instituteId.
 * 2. If session or document by session.instituteId is not found,
 *    gracefully falls back to { identifier: 'primary_institute' } or the primary institute document.
 * This guarantees 100% backward compatibility with single-institute mode
 * while enabling multi-tenant institute scoping.
 */
export async function resolveInstitute(req) {
  await connectToDatabase();
  const session = req ? await getSession(req).catch(() => null) : null;

  let institute = null;

  if (session?.instituteId) {
    try {
      institute = await InstituteData.findById(session.instituteId);
    } catch {
      institute = null;
    }
  }

  if (!institute) {
    // Fallback: search for identifier or first document in collection
    institute = await InstituteData.findOne({ identifier: 'primary_institute' });
  }

  if (!institute) {
    institute = await InstituteData.findOne({});
  }

  if (!institute) {
    return { institute: null, instituteId: null, session };
  }

  return {
    institute,
    instituteId: String(institute._id),
    session,
  };
}

/**
 * Guard helper that checks session roles if required, and returns the target institute.
 */
export async function requireInstitute(req, { roles } = {}) {
  const sessionCheck = await requireSession(req, { roles });
  if (sessionCheck.error) {
    return { institute: null, instituteId: null, session: null, error: sessionCheck.error, status: sessionCheck.status };
  }

  const { institute, instituteId } = await resolveInstitute(req);
  if (!institute) {
    return { institute: null, instituteId: null, session: sessionCheck.session, error: 'Institute record not found.', status: 404 };
  }

  return { institute, instituteId, session: sessionCheck.session, error: null, status: 200 };
}
