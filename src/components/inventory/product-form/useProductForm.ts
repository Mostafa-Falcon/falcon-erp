import { useState, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { safeLower } from '@/lib/format';
import { db } from '@/core/db/app_database';
import { ProductRepository } from '@/modules/inventory/product_repository';
import type { ProductBatch } from '@/types';
import type {
    ProductFormProps,
    UnitLevelItem,
    FormBatchEntry,
    ItemTypeMode,
} from './types';
import { getSubscriptionPermissions } from '@/core/constants/subscription_profiles';
import { useProductLookups } from './hooks/useProductLookups';
import { useProductPricing } from './hooks/useProductPricing';
import { useProductBatches } from './hooks/useProductBatches';
import { saveProductData } from './services/productSaveService';

// null-safe number -> string for form inputs (String(null) would render the literal "null" into number inputs)
const numToStr = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

export function useProductForm({
    orgId,
    categories,
    brands,
    productTypes = [],
    units,
    warehouses = [],
    initial,
    initialUnits = [],
    isPharmacy: isPharmacyProp,
    hideWeight: hideWeightProp,
    activityType: activityTypeProp,
    onSaved,
    onCancel,
}: ProductFormProps) {
    const isShopFitting =
        activityTypeProp === 'shop_fitting' ||
        activityTypeProp === 'decoration' ||
        activityTypeProp === 'decor' ||
        activityTypeProp === 'fitout';
    const shouldHideWeight = hideWeightProp ?? (isShopFitting || isPharmacyProp || false);
    const isEdit = !!initial;
    const fileInputRef = useRef<HTMLInputElement>(null);

    const [isPharmacy, setIsPharmacy] = useState(isPharmacyProp || false);
    const [subTier, setSubTier] = useState('standard');

    const perms = getSubscriptionPermissions(subTier);

    useEffect(() => {
        if (isPharmacyProp !== undefined) {
            setIsPharmacy(isPharmacyProp);
        }
        if (orgId) {
            db.organizations.get(orgId).then((org) => {
                if (org) {
                    if (isPharmacyProp === undefined && org.activity_type === 'pharmacy') {
                        setIsPharmacy(true);
                    }
                    setSubTier(org.subscription_tier || 'standard');
                }
            }).catch(console.error);
        }
    }, [isPharmacyProp, orgId]);

    // =========================================================================
    // 1. شريط التخصيص العلوي
    // =========================================================================
    const [showSpecs, setShowSpecs] = useState(() => {
        if ((isPharmacyProp || isPharmacy) && !initial) return true;
        if (!initial) return false;
        return !!(
            initial.name_en ||
            initial.scientific_name ||
            initial.shelf_location ||
            (initial.alternate_barcodes && initial.alternate_barcodes.length > 0)
        );
    });
    const [showAdvanced, setShowAdvanced] = useState(() => {
        if (!initial) return false;
        return !!(
            initial.is_taxable ||
            (initial.min_stock_alert && initial.min_stock_alert > 0) ||
            !initial.is_active ||
            initial.is_quick_pos ||
            initial.notes
        );
    });
    const [showExpiry, setShowExpiry] = useState(() => {
        if ((isPharmacyProp || isPharmacy) && !initial) return true;
        if (!initial) return false;
        return !!(initial.tracks_expiry || initial.tracks_batch);
    });

    // =========================================================================
    // 2. بيانات الصنف الأساسية والتصنيفات
    // =========================================================================
    const [itemTypeMode, setItemTypeMode] = useState<ItemTypeMode>(() => {
        if (shouldHideWeight) return 'unit';
        return initial?.measurement_type || 'unit';
    });
    const [name, setName] = useState(initial?.name || '');
    const [existingNames, setExistingNames] = useState<{ id: string; name: string; sku: string }[]>([]);
    const [nameEn, setNameEn] = useState(initial?.name_en || '');

    // Existing active item names are used for autocomplete and duplicate prevention.
    useEffect(() => {
        if (!orgId) return;
        let cancelled = false;
        ProductRepository.getAll(orgId)
            .then((list) => {
                if (cancelled) return;
                setExistingNames(
                    list
                        .filter((p) => p.id !== initial?.id)
                        .map((p) => ({ id: p.id, name: p.name, sku: p.sku || '' }))
                );
            })
            .catch(() => setExistingNames([]));
        return () => { cancelled = true; };
    }, [orgId, initial?.id]);
    const [scientificName, setScientificName] = useState(initial?.scientific_name || '');
    const [sku, setSku] = useState(initial?.sku || '');
    const [alternateBarcodes, setAlternateBarcodes] = useState<string[]>(
        initial?.alternate_barcodes || []
    );
    const [shelfLocation, setShelfLocation] = useState(initial?.shelf_location || '');
    const [imageUrl, setImageUrl] = useState<string>(initial?.image_url || '');

    // التصنيفات
    const [categoryId, setCategoryId] = useState(initial?.category_id || 'none');
    const [brandId, setBrandId] = useState(initial?.brand_id || 'none');
    const [productType, setProductType] = useState<string>(initial?.product_type || 'none');

    // الإعدادات المتقدمة
    const [isTaxable, setIsTaxable] = useState(initial?.is_taxable || false);
    const [enableMinStockAlert, setEnableMinStockAlert] = useState(
        (initial?.min_stock_alert ?? 0) > 0
    );
    const [minStockAlert, setMinStockAlert] = useState(
        initial?.min_stock_alert ? String(initial.min_stock_alert) : '5'
    );
    const [isActiveForSale, setIsActiveForSale] = useState(initial?.is_active ?? true);
    const [isQuickPos, setIsQuickPos] = useState(initial?.is_quick_pos || false);
    const [productNotes, setProductNotes] = useState(initial?.notes || '');

    // =========================================================================
    // 3. الخطافات الفرعية المعيارية (Sub-Hooks)
    // =========================================================================
    const {
        uniqueBrands,
        uniqueCategories,
        uniqueProductTypes,
        activeModal,
        setActiveModal,
        modalInputValue,
        setModalInputValue,
        isModalSaving,
        handleModalSave,
        handleDeleteLookupItem,
    } = useProductLookups({
        orgId,
        brands,
        categories,
        productTypes,
        brandId,
        setBrandId,
        categoryId,
        setCategoryId,
        productType,
        setProductType,
    });

    const {
        unitLevels,
        setUnitLevels,
        handleAddSmallerUnit,
        updateUnitLevel,
        removeUnitLevel,
        weightUnitName,
        scaleCode,
        setScaleCode,
        weightOpeningStock,
        setWeightOpeningStock,
        weightPurchasePrice,
        setWeightPurchasePrice,
        weightDiscount,
        setWeightDiscount,
        weightDiscountType,
        setWeightDiscountType,
        weightSalePrice,
        setWeightSalePrice,
        weightOldSalePrice,
        setWeightOldSalePrice,
        weightNewSalePrice,
        setWeightNewSalePrice,
        weightDualPricing,
        setWeightDualPricing,
    } = useProductPricing({
        initial,
        initialUnits,
        units,
        isPharmacy,
    });

    const {
        enableExpiryTracking,
        setEnableExpiryTracking,
        batchEntries,
        setBatchEntries,
        handleAddBatch,
        handleUpdateBatch,
        handleRemoveBatch,
    } = useProductBatches({
        initial,
        itemTypeMode,
    });

    const [isSaving, setIsSaving] = useState(false);

    // =========================================================================
    // 3.1 إعدادات نمط الصيدلية عند إنشاء دواء جديد
    // =========================================================================
    useEffect(() => {
        if (isPharmacy) {
            if (itemTypeMode !== 'unit') {
                setItemTypeMode('unit');
            }
            if (!initial) {
                setShowSpecs(true);
                setShowExpiry(true);
                setEnableExpiryTracking(true);
            }
        }
    }, [isPharmacy, initial, itemTypeMode, setEnableExpiryTracking]);

    // توليد تاريخ صلاحية ورقم تشغيلة تلقائي عند التفعيل إذا كانت القائمة فارغة
    useEffect(() => {
        if (enableExpiryTracking && batchEntries.length === 0 && !initial) {
            handleAddBatch();
        }
    }, [enableExpiryTracking, batchEntries.length, initial, handleAddBatch]);

    // =========================================================================
    // 4. مزامنة بيانات الصنف عند الدخول في وضع التعديل (Edit Hydration)
    // =========================================================================
    useEffect(() => {
        if (!initial) return;

        // 1. البيانات الأساسية
        setItemTypeMode(shouldHideWeight ? 'unit' : (initial.measurement_type || 'unit'));
        setName(initial.name || '');
        setNameEn(initial.name_en || '');
        setScientificName(initial.scientific_name || '');
        setSku(initial.sku || '');
        setAlternateBarcodes(initial.alternate_barcodes || []);
        setShelfLocation(initial.shelf_location || '');
        setImageUrl(initial.image_url || '');

        // 2. التصنيفات
        setCategoryId(initial.category_id || 'none');
        setBrandId(initial.brand_id || 'none');
        setProductType(initial.product_type || 'none');

        // 3. الإعدادات المتقدمة
        setIsTaxable(initial.is_taxable || false);
        setEnableMinStockAlert((initial.min_stock_alert ?? 0) > 0);
        setMinStockAlert(initial.min_stock_alert ? String(initial.min_stock_alert) : '5');
        setIsActiveForSale(initial.is_active ?? true);
        setIsQuickPos(initial.is_quick_pos || false);
        setProductNotes(initial.notes || '');

        // 4. أشرطة التخصيص العلوية
        if (
            initial.name_en ||
            initial.scientific_name ||
            initial.shelf_location ||
            (initial.alternate_barcodes && initial.alternate_barcodes.length > 0)
        ) {
            setShowSpecs(true);
        }
        if (
            initial.is_taxable ||
            (initial.min_stock_alert && initial.min_stock_alert > 0) ||
            !initial.is_active ||
            initial.is_quick_pos ||
            initial.notes
        ) {
            setShowAdvanced(true);
        }
        const hasExpiryTracking = !!(initial.tracks_expiry || initial.tracks_batch);
        setShowExpiry(hasExpiryTracking);
        setEnableExpiryTracking(hasExpiryTracking);

        // 5. بيانات تسعير الوزن
        setScaleCode(initial.scale_code || '');
        const wPurchase = numToStr(initial.raw_purchase_price ?? initial.purchase_price);
        const wDisc = numToStr(initial.purchase_discount_value);
        const wDiscType = initial.purchase_discount_type || 'percent';

        setWeightPurchasePrice(wPurchase);
        setWeightDiscount(wDisc);
        setWeightDiscountType(wDiscType);
        setWeightSalePrice(numToStr(initial.sale_price));
        setWeightOldSalePrice(numToStr(initial.old_sale_price));
        setWeightNewSalePrice(numToStr(initial.sale_price));
        setWeightDualPricing(initial.has_dual_pricing ?? !!initial.old_sale_price);

        // 6. بيانات وحدات القطع (الوحدة الأساسية والمستويات الفرعية) الفعلية المُدخلة من صاحب المنشأة
        const initialPurchase = numToStr(initial.raw_purchase_price ?? initial.purchase_price);
        const initialDiscount = numToStr(initial.purchase_discount_value);
        const initialDiscType = initial.purchase_discount_type || 'percent';

        const sortedInitialUnits = [...(initialUnits || [])].sort(
            (a, b) => (a.level_order || 0) - (b.level_order || 0)
        );

        const loadResolvedUnitLevels = async () => {
            let baseUnitName = units.find((u) => u.id === initial.base_unit_id)?.name || '';
            if (!baseUnitName && initial.base_unit_id) {
                const uRec = await db.units.get(initial.base_unit_id);
                if (uRec?.name) baseUnitName = uRec.name;
            }

            const level1: UnitLevelItem = {
                id: 'level-1',
                unitName: baseUnitName,
                conversionFactor: '1',
                openingStock: '',
                allowSale: true,
                purchasePrice: initialPurchase,
                discountValue: initialDiscount,
                discountType: initialDiscType,
                dualPricing: initial.has_dual_pricing ?? !!initial.old_sale_price,
                salePrice: numToStr(initial.sale_price),
                oldSalePrice: numToStr(initial.old_sale_price),
                newSalePrice: numToStr(initial.sale_price),
            };

            const secondaryLevels: UnitLevelItem[] = await Promise.all(
                sortedInitialUnits.slice(0, 2).map(async (u, idx) => {
                    let actualName = u.unit_name || units.find((un) => un.id === u.unit_id)?.name || '';
                    if (!actualName && u.unit_id) {
                        const uRec = await db.units.get(u.unit_id);
                        if (uRec?.name) actualName = uRec.name;
                    }

                    return {
                        id: u.id || `level-${idx + 2}`,
                        unitName: actualName,
                        conversionFactor: String(u.conversion_factor || ''),
                        openingStock: '',
                        allowSale: u.is_default_sale ?? true,
                        purchasePrice: numToStr(u.raw_purchase_price ?? u.purchase_price),
                        discountValue: numToStr(u.purchase_discount_value),
                        discountType: (u.purchase_discount_type || 'percent') as 'percent' | 'amount',
                        dualPricing: u.has_dual_pricing ?? !!u.old_sale_price,
                        salePrice: numToStr(u.sale_price),
                        oldSalePrice: numToStr(u.old_sale_price),
                        newSalePrice: numToStr(u.sale_price),
                    };
                })
            );

            setUnitLevels([level1, ...secondaryLevels]);
        };

        loadResolvedUnitLevels().catch(console.error);

        // 7. تحميل تشغيلات الصلاحية السابقة إن وُجدت وفقط إذا كان الصنف مفعّل به تتبع الصلاحية
        if (hasExpiryTracking) {
            ProductRepository.getProductBatches(initial.id)
                .then((batches: ProductBatch[]) => {
                    // استبعاد أي تشغيلات افتتاحية افتراضية ليس لها تاريخ صلاحية
                    const userBatches = (batches || []).filter(
                        (b) => b.expiry_date || !b.batch_number.startsWith('OPN-')
                    );
                    if (userBatches.length > 0) {
                        const mapped: FormBatchEntry[] = userBatches.map((b) => {
                            let day = '';
                            let month = '';
                            let year = '';
                            if (b.expiry_date) {
                                const parts = b.expiry_date.split('-');
                                if (parts.length === 3) {
                                    year = parts[0];
                                    month = parts[1];
                                    day = parts[2];
                                }
                            }
                            return {
                                id: b.id,
                                quantity: String(b.current_quantity ?? b.initial_quantity ?? 1),
                                unitLevelId: initial.measurement_type === 'weight' ? 'weight' : 'level-1',
                                day,
                                month,
                                year,
                                batchNumber: b.batch_number || '',
                            };
                        });
                        setBatchEntries(mapped);
                    } else {
                        setBatchEntries([]);
                    }
                })
                .catch(console.error);
        } else {
            setBatchEntries([]);
        }

        // 8. جلب رصيد المخزون المسجل للصنف لوضعه في خانة الرصيد
        db.stock_levels.where('product_id').equals(initial.id).toArray()
            .then((levels) => {
                const totalQty = levels.reduce((acc, l) => acc + (l.quantity || 0), 0);
                if (totalQty > 0) {
                    setUnitLevels((prev) => {
                        if (prev.length === 0) return prev;
                        const updated = [...prev];
                        updated[0] = { ...updated[0], openingStock: String(totalQty) };
                        return updated;
                    });
                    setWeightOpeningStock(String(totalQty));
                }
            })
            .catch(console.error);
    }, [initial, initialUnits, units, setUnitLevels, setScaleCode, setWeightPurchasePrice, setWeightDiscount, setWeightDiscountType, setWeightSalePrice, setWeightOldSalePrice, setWeightNewSalePrice, setWeightDualPricing, setWeightOpeningStock, setBatchEntries]);

    // =========================================================================
    // 5. العمليات المساعدة (Barcode, Images, Reset, Submit)
    // =========================================================================
    const handleGenerateRandomBarcode = () => {
        const rand = '628' + Math.floor(100000000 + Math.random() * 900000000).toString();
        setSku(rand);
        toast.success('تم توليد باركود تلقائي بنجاح');
    };

    const handleAddAlternateBarcode = () => {
        setAlternateBarcodes((prev) => [...prev, '']);
    };

    const handleUpdateAlternateBarcode = (idx: number, val: string) => {
        setAlternateBarcodes((prev) => prev.map((b, i) => (i === idx ? val : b)));
    };

    const handleRemoveAlternateBarcode = (idx: number) => {
        setAlternateBarcodes((prev) => prev.filter((_, i) => i !== idx));
    };

    const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (!perms.canUploadProductImages) {
            toast.error('رفع واستضافة صور الأصناف ميزة حصرية لحسابات VIP جولد (👑). يرجى الترقية لباقة VIP جولد لتفعيل رفع الصور.');
            return;
        }
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) {
            toast.error('حجم الصورة يجب ألا يتجاوز 5 ميجابايت');
            return;
        }
        const reader = new FileReader();
        reader.onload = (event) => {
            setImageUrl(event.target?.result as string);
            toast.success('تم رفـع وتجهيز صورة الصنف بنجاح!');
        };
        reader.readAsDataURL(file);
    };

    const handleResetForm = () => {
        setName('');
        setNameEn('');
        setScientificName('');
        setSku('');
        setAlternateBarcodes([]);
        setShelfLocation('');
        setImageUrl('');
        setScaleCode('');
        setCategoryId('none');
        setBrandId('none');
        setProductType('none');
        setIsTaxable(false);
        setEnableMinStockAlert(false);
        setMinStockAlert('5');
        setIsActiveForSale(true);
        setIsQuickPos(false);
        setProductNotes('');
        setShowSpecs(false);
        setShowAdvanced(false);
        setShowExpiry(false);
        setEnableExpiryTracking(false);
        setBatchEntries([]);
        setUnitLevels([
            {
                id: 'level-1',
                unitName: '',
                conversionFactor: '1',
                openingStock: '',
                allowSale: true,
                purchasePrice: '',
                discountValue: '',
                discountType: 'percent',
                dualPricing: false,
                salePrice: '',
                oldSalePrice: '',
                newSalePrice: '',
            },
        ]);
        setWeightOpeningStock('');
        setWeightPurchasePrice('');
        setWeightDiscount('');
        setWeightSalePrice('');
        setWeightOldSalePrice('');
        setWeightNewSalePrice('');
        setWeightDualPricing(false);
        toast.info('تم تفريغ كافة حقول البيانات.');
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!name.trim()) {
            toast.error('يرجى إدخال اسم الصنف.');
            return;
        }

        if (itemTypeMode === 'unit') {
            const hasLevel2 = Boolean(unitLevels[1]?.unitName.trim());
            const hasLevel3 = Boolean(unitLevels[2]?.unitName.trim());
            if (hasLevel3 && !hasLevel2) {
                toast.error('يجب تحديد الوحدة الثانية قبل إضافة مستوى التعبئة الثالث.');
                return;
            }

            const configuredLevels = unitLevels.filter((level) => level.unitName.trim());
            const normalizedUnits = configuredLevels.map((level) => safeLower(level.unitName.trim()));
            if (new Set(normalizedUnits).size !== normalizedUnits.length) {
                toast.error('لا يمكن تكرار اسم الوحدة داخل مستويات تعبئة الصنف.');
                return;
            }

            for (let index = 1; index < unitLevels.length; index++) {
                if (!unitLevels[index]?.unitName.trim()) continue;
                const factor = Number(unitLevels[index].conversionFactor);
                if (!Number.isFinite(factor) || factor < 1) {
                    toast.error(`معامل تفكيك «${unitLevels[index].unitName}» يجب أن يكون رقمًا صالحًا وأكبر من أو يساوي 1.`);
                    return;
                }
            }
            if (configuredLevels.length > 3) {
                toast.error('الحد الأقصى لمستويات التعبئة هو ثلاثة مستويات.');
                return;
            }
        }

        const normalizedName = safeLower(name).replace(/\s+/g, ' ').trim();
        const duplicateMatches = await ProductRepository.search(normalizedName, orgId, 20);
        if (
            duplicateMatches.some(
                (p) => p.id !== initial?.id && safeLower(p.name).replace(/\s+/g, ' ').trim() === normalizedName
            )
        ) {
            toast.error('هذا الصنف مسجّل بالفعل. اختر الاسم من القائمة المقترحة بدل إنشاء صنف مكرر.');
            return;
        }

        setIsSaving(true);
        try {
            // حساب أسعار الشراء والبيع تلقائياً للوحدات الفرعية إن لم يدخلها المستخدم
            const preparedUnitLevels = unitLevels.map((lvl) => ({ ...lvl }));
            const activeItemMode = shouldHideWeight ? 'unit' : itemTypeMode;
            if (activeItemMode === 'unit' && preparedUnitLevels.length > 1) {
                for (let i = 1; i < preparedUnitLevels.length; i++) {
                    const factor = parseFloat(preparedUnitLevels[i].conversionFactor || '0');
                    if (factor > 0) {
                        const prevLvl = preparedUnitLevels[i - 1];
                        const prevCost = parseFloat(prevLvl.purchasePrice || '0');
                        const prevSale = parseFloat(prevLvl.newSalePrice || prevLvl.salePrice || '0');

                        const currentCost = parseFloat(preparedUnitLevels[i].purchasePrice || '0');
                        if ((!preparedUnitLevels[i].purchasePrice || currentCost <= 0) && prevCost > 0) {
                            preparedUnitLevels[i].purchasePrice = (prevCost / factor).toFixed(2);
                        }

                        const currentSale = parseFloat(preparedUnitLevels[i].newSalePrice || preparedUnitLevels[i].salePrice || '0');
                        if ((!preparedUnitLevels[i].salePrice || currentSale <= 0) && prevSale > 0) {
                            const calcSale = (prevSale / factor).toFixed(2);
                            preparedUnitLevels[i].salePrice = calcSale;
                            if (preparedUnitLevels[i].dualPricing) {
                                preparedUnitLevels[i].newSalePrice = calcSale;
                            }
                        }
                    }
                }
            }

            await saveProductData({
                orgId,
                isEdit,
                initial,
                name,
                nameEn,
                scientificName,
                shelfLocation,
                imageUrl,
                sku,
                alternateBarcodes,
                categoryId,
                brandId,
                productType,
                itemTypeMode: activeItemMode,
                scaleCode,
                isTaxable,
                showSpecs,
                showAdvanced,
                showExpiry,
                enableExpiryTracking,
                enableMinStockAlert,
                minStockAlert,
                isActiveForSale,
                isQuickPos,
                productNotes,
                units,
                unitLevels: preparedUnitLevels,
                weightOpeningStock,
                weightPurchasePrice,
                weightDiscount,
                weightDiscountType,
                weightSalePrice,
                weightOldSalePrice,
                weightNewSalePrice,
                weightDualPricing,
                batchEntries,
                warehouses,
            });

            toast.success('تم حفظ الصنف بنجاح!');
            onSaved();
        } catch (err) {
            console.error(err);
            const msg = err instanceof Error ? err.message : (typeof err === 'string' ? err : String(err));
            toast.error(`حدث خطأ أثناء حفظ الصنف: ${msg}`);
        } finally {
            setIsSaving(false);
        }
    };

    const normalizedNameForCheck = safeLower(name).replace(/\s+/g, ' ').trim();
    const isDuplicateName =
        normalizedNameForCheck.length > 0 &&
        existingNames.some(
            (p) => safeLower(p.name).replace(/\s+/g, ' ').trim() === normalizedNameForCheck
        );

    return {
        isEdit,
        isPharmacy,
        isDuplicateName,
        fileInputRef,
        // Bar
        showSpecs,
        setShowSpecs,
        showAdvanced,
        setShowAdvanced,
        showExpiry,
        setShowExpiry,
        // Lookups
        uniqueBrands,
        uniqueCategories,
        uniqueProductTypes,
        // Basic info
        itemTypeMode,
        setItemTypeMode,
        name,
        setName,
        existingNames,
        nameEn,
        setNameEn,
        scientificName,
        setScientificName,
        sku,
        setSku,
        alternateBarcodes,
        shelfLocation,
        setShelfLocation,
        imageUrl,
        setImageUrl,
        categoryId,
        setCategoryId,
        brandId,
        setBrandId,
        productType,
        setProductType,
        // Advanced
        isTaxable,
        setIsTaxable,
        enableMinStockAlert,
        setEnableMinStockAlert,
        minStockAlert,
        setMinStockAlert,
        isActiveForSale,
        setIsActiveForSale,
        isQuickPos,
        setIsQuickPos,
        productNotes,
        setProductNotes,
        // Expiry
        enableExpiryTracking,
        setEnableExpiryTracking,
        batchEntries,
        // Modal
        activeModal,
        setActiveModal,
        modalInputValue,
        setModalInputValue,
        isModalSaving,
        handleModalSave,
        handleDeleteLookupItem,
        // Unit levels
        unitLevels,
        handleAddSmallerUnit,
        updateUnitLevel,
        removeUnitLevel,
        // Weight
        weightUnitName,
        scaleCode,
        setScaleCode,
        weightOpeningStock,
        setWeightOpeningStock,
        weightPurchasePrice,
        setWeightPurchasePrice,
        weightDiscount,
        setWeightDiscount,
        weightDiscountType,
        setWeightDiscountType,
        weightSalePrice,
        setWeightSalePrice,
        weightOldSalePrice,
        setWeightOldSalePrice,
        weightNewSalePrice,
        setWeightNewSalePrice,
        weightDualPricing,
        setWeightDualPricing,
        canUploadProductImages: perms.canUploadProductImages,
        // Actions & state
        isSaving,
        handleGenerateRandomBarcode,
        handleAddAlternateBarcode,
        handleUpdateAlternateBarcode,
        handleRemoveAlternateBarcode,
        handleImageUpload,
        handleAddBatch,
        handleUpdateBatch,
        handleRemoveBatch,
        handleResetForm,
        handleSubmit,
        onCancel,
    };
}