import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase-admin';

export async function POST(req: Request) {
	try {
		const {
			email,
			password,
			fullName,
			phone,
			orgId,
			orgName,
			activityType,
			transportToken,
			branchId,
			warehouseId,
			treasuryId,
			userId
		} = await req.json();

		if (!email || !password) {
			return NextResponse.json(
				{ error: 'البريد الإلكتروني وكلمة المرور مطلوبان.' },
				{ status: 400 }
			);
		}

		const role = 'owner'; // Public signup can create a tenant owner only; platform admins are provisioned separately.
		const cleanEmail = String(email).trim().toLowerCase();
		const cleanPassword = String(password).trim();
		const isUuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanPassword.length < 8 ||
			!isUuid(orgId) || !isUuid(branchId) || !isUuid(warehouseId) || !isUuid(treasuryId) || !isUuid(userId) ||
			typeof transportToken !== 'string' || transportToken.length < 32) {
			return NextResponse.json({ error: 'بيانات التسجيل غير مكتملة أو غير صالحة.' }, { status: 400 });
		}
		const allowedActivityTypes = new Set([
			'retail', 'supermarket', 'pharmacy', 'clothing', 'electronics', 'mobile_shop',
			'hardware', 'restaurant', 'cafe', 'shop_fitting', 'education', 'services'
		]);
		if (typeof activityType !== 'string' || !allowedActivityTypes.has(activityType.trim().toLowerCase())) {
			return NextResponse.json({ error: 'اختر مجال نشاط صالحًا للمنشأة.' }, { status: 400 });
		}
		const cleanActivityType = activityType.trim().toLowerCase();
		const cleanFullName = fullName?.trim() || 'مدير النظام';
		const now = new Date().toISOString();
		const trialExpiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

		const supabaseAdmin = createAdminClient();

		// 1. Create or update user in Supabase auth.users directly via admin API
		let authUserId: string | null = null;
		const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
			email: cleanEmail,
			password: cleanPassword,
			email_confirm: true,
			user_metadata: {
				full_name: cleanFullName,
				org_id: orgId || '',
				role: role,
				account_type: 'business_owner',
				activity_type: cleanActivityType,
				subscription_tier: 'trial'
			}
		});

		if (authError) {
			// A public signup request must NEVER reset an existing account password.
			// Existing accounts require the authenticated password-reset flow.
			if (
				authError.message.toLowerCase().includes('already registered') ||
				authError.message.toLowerCase().includes('already exists')
			) {
				return NextResponse.json(
					{ error: 'هذا البريد مسجل بالفعل. استخدم تسجيل الدخول أو استعادة كلمة المرور.' },
					{ status: 409 }
				);
			}
			console.error('[register-user] auth.admin.createUser failed:', authError.message);
			return NextResponse.json({ error: 'تعذر إنشاء حساب الدخول الآمن.' }, { status: 502 });
		} else if (authData?.user) {
			authUserId = authData.user.id;
		} else {
			return NextResponse.json({ error: 'لم يتم إنشاء حساب الدخول.' }, { status: 502 });
		}

		// 2. The public registration RPC creates the empty organization first.
		// Bind this provisioning request to that one-time transport token; never overwrite an existing tenant by ID alone.
		if (orgId) {
			const { data: precreatedOrg, error: precheckError } = await supabaseAdmin
				.from('organizations').select('id, transport_token, created_at, subscription_status').eq('id', orgId).maybeSingle();
			const { count: existingUsers, error: usersCheckError } = await supabaseAdmin.from('users').select('id', { count: 'exact', head: true }).eq('org_id', orgId);
			const recentlyCreated = precreatedOrg?.created_at && (Date.now() - new Date(precreatedOrg.created_at).getTime()) <= 10 * 60 * 1000;
			if (precheckError || usersCheckError || !precreatedOrg || !recentlyCreated || existingUsers !== 0 || !transportToken || precreatedOrg.transport_token !== transportToken || precreatedOrg.subscription_status !== 'trial') {
				await supabaseAdmin.auth.admin.deleteUser(authUserId);
				return NextResponse.json({ error: 'تعذر التحقق من طلب إنشاء المنشأة. أعد التسجيل من صفحة إنشاء الحساب.' }, { status: 403 });
			}
			const { error: orgErr } = await supabaseAdmin.from('organizations').update(
				{
					name: orgName || `مؤسسة ${cleanFullName}`,
					currency: 'EGP',
					activity_type: cleanActivityType,
					phone: phone?.trim() || null,
					subscription_tier: 'trial',
					subscription_status: 'trial',
					trial_ends_at: trialExpiresAt,
					subscription_expires_at: trialExpiresAt,
					transport_token: transportToken || '',
					is_active: true,
					updated_at: now
				}
			).eq('id', orgId).eq('transport_token', transportToken);
			if (orgErr) {
				console.error('[register-user] organization update error:', orgErr.message);
				await supabaseAdmin.from('organizations').delete().eq('id', orgId).eq('transport_token', transportToken);
				await supabaseAdmin.auth.admin.deleteUser(authUserId);
				return NextResponse.json({ error: 'تعذر تجهيز بيانات المنشأة. أعد التسجيل أو تواصل مع الدعم.' }, { status: 500 });
			}

			// 3. Populate public.branches
			if (branchId) {
				const { error: branchErr } = await supabaseAdmin.from('branches').insert(
					{
						id: branchId,
						org_id: orgId,
						code: 'BR-01',
						name: 'الفرع الرئيسي',
						is_main: true,
						is_active: true,
						created_at: now,
						updated_at: now
					},
				);
				if (branchErr) {
					console.error('[register-user] branch insert error:', branchErr.message);
					await supabaseAdmin.from('organizations').delete().eq('id', orgId).eq('transport_token', transportToken);
					await supabaseAdmin.auth.admin.deleteUser(authUserId);
					return NextResponse.json({ error: 'تعذر إنشاء الفرع الرئيسي. أعد التسجيل أو تواصل مع الدعم.' }, { status: 500 });
				}
			}

			// 4. Populate public.warehouses
			if (warehouseId && branchId) {
				const { error: whErr } = await supabaseAdmin.from('warehouses').insert(
					{
						id: warehouseId,
						org_id: orgId,
						branch_id: branchId,
						code: 'WH-01',
						name: 'المستودع الرئيسي',
						is_main: true,
						is_active: true,
						created_at: now,
						updated_at: now
					},
				);
				if (whErr) {
					console.error('[register-user] warehouse insert error:', whErr.message);
					await supabaseAdmin.from('organizations').delete().eq('id', orgId).eq('transport_token', transportToken);
					await supabaseAdmin.auth.admin.deleteUser(authUserId);
					return NextResponse.json({ error: 'تعذر إنشاء المخزن الرئيسي. أعد التسجيل أو تواصل مع الدعم.' }, { status: 500 });
				}
			}

			// 5. Populate public.treasuries
			if (treasuryId && branchId) {
				const { error: trErr } = await supabaseAdmin.from('treasuries').insert(
					{
						id: treasuryId,
						org_id: orgId,
						branch_id: branchId,
						name: 'الخزينة الرئيسية',
						account_code: '1110',
						type: 'safe',
						current_balance: 0,
						is_default: true,
						is_active: true,
						created_at: now,
						updated_at: now
					},
				);
				if (trErr) {
					console.error('[register-user] treasury insert error:', trErr.message);
					await supabaseAdmin.from('organizations').delete().eq('id', orgId).eq('transport_token', transportToken);
					await supabaseAdmin.auth.admin.deleteUser(authUserId);
					return NextResponse.json({ error: 'تعذر إنشاء الخزينة الرئيسية. أعد التسجيل أو تواصل مع الدعم.' }, { status: 500 });
				}
			}

			// 6. Populate public.users
			const finalUserId = userId || authUserId || crypto.randomUUID();
			const { error: userErr } = await supabaseAdmin.from('users').insert(
				{
					id: finalUserId,
					org_id: orgId,
					branch_id: branchId || orgId,
					username: cleanEmail.split('@')[0] || 'admin',
					full_name: cleanFullName,
					email: cleanEmail,
					phone: phone?.trim() || null,
					role: role,
					pin_code_hash: cleanPassword,
					is_active: true,
					created_at: now,
					updated_at: now
				}
			);
			if (userErr) {
				console.error('[register-user] user insert error:', userErr.message);
				await supabaseAdmin.from('organizations').delete().eq('id', orgId).eq('transport_token', transportToken);
				await supabaseAdmin.auth.admin.deleteUser(authUserId);
				return NextResponse.json({ error: 'تعذر إنشاء حساب مالك المنشأة. أعد التسجيل أو تواصل مع الدعم.' }, { status: 500 });
			}
		}

		return NextResponse.json({
			success: true,
			authUserId,
			message: 'User and organization successfully provisioned in cloud.'
		});
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : 'Internal server error';
		console.error('[register-user] fatal error:', msg);
		return NextResponse.json({ error: msg }, { status: 500 });
	}
}
