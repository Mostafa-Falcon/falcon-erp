export interface ReconcileControllerDeps {
	pullAll: () => Promise<unknown>;
	pushAll: () => Promise<unknown>;
	onNotify: () => void;
	onPullError?: (error: unknown) => void;
	onPushError?: (error: unknown) => void;
}

export interface ReconcileController {
	reconcile: () => Promise<void>;
	dispose: () => void;
	isReconciling: () => boolean;
}

/**
 * منسّق دورة السحب ثم الدفع لـ AppShell:
 * - يمنع الدورات المتوازية عبر single-flight محلي.
 * - يجدول أي طلب يصل أثناء دورة نشطة بدل إسقاطه.
 * - يؤجّل الدفع إذا فشل السحب حتى لا تُدفع تغييرات دون مصالحة.
 * - يتوقف فوراً عند استدعاء dispose (تغيير المؤسسة أو إغلاق الجلسة).
 */
export function createReconcileController(deps: ReconcileControllerDeps): ReconcileController {
	let reconciling = false;
	let reconcileRequested = false;
	let disposed = false;

	const reconcile = async (): Promise<void> => {
		if (disposed) return;
		if (reconciling) {
			reconcileRequested = true;
			return;
		}
		reconciling = true;
		try {
			do {
				if (disposed) break;
				reconcileRequested = false;
				try {
					await deps.pullAll();
				} catch (pullError) {
					deps.onPullError?.(pullError);
					continue;
				}
				if (disposed) break;
				try {
					await deps.pushAll();
				} catch (pushError) {
					deps.onPushError?.(pushError);
				}
				if (!disposed) {
					deps.onNotify();
				}
			} while (reconcileRequested && !disposed);
		} finally {
			reconciling = false;
			if (reconcileRequested && !disposed) {
				void reconcile();
			}
		}
	};

	const dispose = (): void => {
		disposed = true;
		reconcileRequested = false;
	};

	return {
		reconcile,
		dispose,
		isReconciling: () => reconciling
	};
}
