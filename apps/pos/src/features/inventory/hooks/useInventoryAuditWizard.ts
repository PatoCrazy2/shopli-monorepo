import { useState, useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useInventory } from "./useInventory";
import type { Product, AuditItem } from "../types/inventory.types";


export function useInventoryAuditWizard() {
    const { getProductsForAudit, saveAudit } = useInventory();
    const location = useLocation();

    // Estado del Wizard
    const [auditProducts, setAuditProducts] = useState<Product[]>([]);
    const [currentIndex, setCurrentIndex] = useState(0);
    const [isComplete, setIsComplete] = useState(false);

    // Estado del paso actual
    const [countedAmount, setCountedAmount] = useState("");
    const [attempts, setAttempts] = useState(0);
    const [showWarning, setShowWarning] = useState(false);

    // Si falla el segundo intento
    const [requiresReason, setRequiresReason] = useState(false);
    const [selectedReason, setSelectedReason] = useState("");
    const [comments, setComments] = useState("");

    // Acumulador de resultados
    const [auditResults, setAuditResults] = useState<Omit<AuditItem, 'id' | 'auditId' | 'createdAt'>[]>([]);

    useEffect(() => {
        // Inicializar los productos al cargar
        if (auditProducts.length === 0) {
            const prods = getProductsForAudit();
            if (prods.length > 0) {
                // eslint-disable-next-line react-hooks/set-state-in-effect
                setAuditProducts(prods);
            }
        }
    }, [getProductsForAudit, auditProducts.length]);

    // Helper to get physical money passed via navigation state if any, else 0
    const physicalAmountPassed = location.state?.physicalCount || 0;

    const currentProduct = auditProducts.length > 0 ? auditProducts[currentIndex] : null;

    const handleNext = async (): Promise<boolean> => {
        if (!currentProduct) return false;

        const parsedCount = parseInt(countedAmount, 10);
        if (isNaN(parsedCount)) return false;

        const discrepancy = parsedCount - currentProduct.stock;

        // Reglas de negocio de la auditoría rápida:
        // 1. Si coincide, avanzar al siguiente.
        // 2. Si es el primer intento fallido -> Mostrar alerta.
        // 3. Si es el segundo intento fallido -> Requerir motivo.

        if (discrepancy === 0) {
            await recordResultAndProceed(discrepancy, parsedCount);
            return true;
        } else {
            // Hay discrepancia
            if (attempts === 0) {
                setShowWarning(true);
                setAttempts(1);
                setCountedAmount(""); // Obligar a reingresar
                return false;
            } else if (attempts === 1 && !requiresReason) {
                // Segundo intento falido -> Abrir campos de motivo
                setRequiresReason(true);
                return false;
            } else {
                // Ya se llenó el motivo
                if (requiresReason && (!selectedReason || !comments)) {
                    alert("Debe seleccionar un motivo y dejar un comentario.");
                    return false;
                }
                await recordResultAndProceed(discrepancy, parsedCount);
                return true;
            }
        }
    };

    const recordResultAndProceed = async (discrepancy: number, countedAmount: number) => {
        if (!currentProduct) return;

        const itemResult = {
            productId: currentProduct.id,
            productName: currentProduct.nombre,
            expectedStock: currentProduct.stock,
            countedStock: countedAmount,
            discrepancy,
            reason: requiresReason ? selectedReason : undefined,
            comments: requiresReason ? comments : undefined,
        };

        const newResults = [...auditResults, itemResult];
        setAuditResults(newResults);

        // Limpiar estado para el siguiente
        setCountedAmount("");
        setAttempts(0);
        setShowWarning(false);
        setRequiresReason(false);
        setSelectedReason("");
        setComments("");

        if (currentIndex < auditProducts.length - 1) {
            setCurrentIndex(currentIndex + 1);
        } else {
            // Finalizó la auditoría: Esperamos a que Dexie persista el registro completo antes de iniciar el cierre de turno
            setIsComplete(true);
            await saveAudit(newResults);
        }
    };

    return {
        auditProducts,
        currentIndex,
        currentProduct,
        isComplete,
        countedAmount,
        setCountedAmount,
        showWarning,
        requiresReason,
        selectedReason,
        setSelectedReason,
        comments,
        setComments,
        handleNext,
        physicalAmountPassed
    };
}
