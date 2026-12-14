const mongoose = require("mongoose");
const Order = require("../models/Order");
const Payment = require("../models/Payment");
const {
    createEasebuzzOrder,
    verifyEasebuzzResponse
} = require("../services/easebuzzService");

const clientUrl = () => process.env.CLIENT_URL || "http://localhost:5173";

const responseAmountInPaise = (amount) => {
    const rupees = Number(amount);
    if (!Number.isFinite(rupees) || rupees <= 0) return null;
    return Math.round(rupees * 100);
};

const allowedPaymentTransitions = {
    created: ["pending", "failed"],
    pending: ["paid", "failed"],
    paid: ["refunded"],
    failed: [],
    refunded: []
};

const canTransitionPayment = (currentStatus, newStatus) => {
    return (
        allowedPaymentTransitions[currentStatus] &&
        allowedPaymentTransitions[currentStatus].includes(newStatus)
    );
};

const updatePaymentStatus = async (
    paymentId,
    newStatus,
    extraFields = {}
) => {
    const session = await mongoose.startSession();

    try {
        session.startTransaction();

        const payment = await Payment.findById(paymentId).session(session);

        if (!payment) {
            throw new Error("Payment not found");
        }

        if (!canTransitionPayment(payment.status, newStatus)) {
            throw new Error(
                `Invalid payment status transition from ${payment.status} to ${newStatus}`
            );
        }

        const order = await Order.findById(payment.order).session(session);

        if (!order) {
            throw new Error("Order linked to payment not found");
        }

        if (payment.status !== order.paymentStatus) {
            throw new Error(
                `Payment and order payment status are inconsistent: payment=${payment.status}, order=${order.paymentStatus}`
            );
        }

        payment.status = newStatus;
        Object.assign(payment, extraFields);
        order.paymentStatus = newStatus;

        await payment.save({ session });
        await order.save({ session });

        await session.commitTransaction();

        return {
            payment,
            order
        };

    } catch (error) {
        await session.abortTransaction();
        throw error;

    } finally {
        await session.endSession();
    }
};

const markPaymentPending = async (paymentId, extraFields = {}) => {
    return updatePaymentStatus(paymentId, "pending", extraFields);
};

const markPaymentPaid = async (paymentId, extraFields = {}) => {
    return updatePaymentStatus(paymentId, "paid", extraFields);
};

const markPaymentFailed = async (paymentId, failureReason = null) => {
    const extraFields = {};
    if (failureReason) {
        extraFields.failureReason = failureReason;
    }
    return updatePaymentStatus(paymentId, "failed", extraFields);
};

const markPaymentRefunded = async (paymentId, extraFields = {}) => {
    return updatePaymentStatus(paymentId, "refunded", extraFields);
};

const createPayment = async (req, res) => {
    try {
        const order = await Order.findOne({
            _id: req.body.orderId,
            user: req.user._id
        });

        if (!order) {
            return res.status(404).json({
                success: false,
                message: "Order not found"
            });
        }

        if (order.status === "cancelled") {
            return res.status(400).json({
                success: false,
                message: "Cannot pay for a cancelled order"
            });
        }

        if (order.status !== "pending" &&
            order.status !== "confirmed" &&
            order.status !== "processing" &&
            order.status !== "shipped") {
            return res.status(400).json({
                success: false,
                message: "Order cannot accept payment in its current status"
            });
        }

        if (order.paymentStatus === "paid") {
            return res.status(400).json({
                success: false,
                message: "Order has already been paid"
            });
        }

        if (order.paymentStatus === "refunded") {
            return res.status(400).json({
                success: false,
                message: "Order payment has already been refunded"
            });
        }

        const existingPayment = await Payment.findOne({
            order: order._id,
            status: {
                $in: ["created", "pending", "paid"]
            }
        }).sort({
            createdAt: -1
        });

        if (existingPayment?.status === "paid") {
            return res.status(200).json({
                success: true,
                message: "Existing payment found",
                payment: existingPayment
            });
        }

        const txnid = `afc${order._id}${Date.now().toString(36)}`;
        const easebuzzOrder = await createEasebuzzOrder({
            amountInPaise: order.totalAmountInPaise,
            receipt: txnid,
            customer: {
                name: order.shippingAddress?.fullName || req.user.name,
                email: order.shippingAddress?.email || req.user.email,
                phone: order.shippingAddress?.phone || "9999999999"
            }
        });

        const payment = existingPayment
            ? await Payment.findByIdAndUpdate(
                existingPayment._id,
                { providerOrderId: easebuzzOrder.txnid, failureReason: undefined },
                { new: true }
            )
            : await Payment.create({
                order: order._id,
                user: req.user._id,
                amountInPaise: order.totalAmountInPaise,
                currency: "INR",
                provider: "easebuzz",
                providerOrderId: easebuzzOrder.txnid,
                status: "created"
            });

        return res.status(existingPayment ? 200 : 201).json({
            success: true,
            message: "Payment created successfully with Easebuzz",
            payment,
            easebuzzOrder
        });

    } catch (error) {
        console.error("Create payment error:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Server error during payment creation"
        });
    }
};

const getPaymentById = async (req, res) => {
    try {
        const payment = await Payment.findOne({
            _id: req.params.id,
            user: req.user._id
        });

        if (!payment) {
            return res.status(404).json({
                success: false,
                message: "Payment not found"
            });
        }

        return res.status(200).json({
            success: true,
            payment
        });

    } catch (error) {
        console.error("Get payment error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

const settleEasebuzzResponse = async (gatewayResponse) => {
    if (!verifyEasebuzzResponse(gatewayResponse)) {
        return { statusCode: 400, body: { success: false, message: "Payment response could not be verified" } };
    }

    const payment = await Payment.findOne({ providerOrderId: gatewayResponse.txnid });
    if (!payment) {
        return { statusCode: 404, body: { success: false, message: "Payment record not found for this Easebuzz transaction" } };
    }

    const order = await Order.findById(payment.order);
    if (!order) {
        return { statusCode: 404, body: { success: false, message: "Order linked to payment not found" } };
    }

    const paidAmount = responseAmountInPaise(gatewayResponse.amount);
    if (paidAmount !== payment.amountInPaise || paidAmount !== order.totalAmountInPaise) {
        if (payment.status === "created" || payment.status === "pending") {
            await markPaymentFailed(payment._id, "Amount mismatch during verification");
        }
        return { statusCode: 400, body: { success: false, message: "Payment amount does not match order amount" } };
    }

    if (String(gatewayResponse.status).toLowerCase() !== "success") {
        if (payment.status === "created" || payment.status === "pending") {
            await markPaymentFailed(payment._id, gatewayResponse.error_Message || gatewayResponse.error || "Payment was not completed");
        }
        return { statusCode: 400, body: { success: false, message: "Payment was not completed", orderId: String(order._id) } };
    }

    if (payment.status !== "paid") {
        if (payment.status === "created") {
            await markPaymentPending(payment._id);
        }
        await markPaymentPaid(payment._id, {
            providerPaymentId: gatewayResponse.easepayid || gatewayResponse.txnid
        });
        if (order.status === "pending") {
            order.status = "confirmed";
            await order.save();
        }
    }

    const settled = await Payment.findById(payment._id);
    const settledOrder = await Order.findById(order._id);
    return {
        statusCode: 200,
        body: {
            success: true,
            message: "Payment verified and order confirmed successfully with Easebuzz",
            order: settledOrder,
            payment: settled,
            orderId: String(order._id)
        }
    };
};

const verifyPayment = async (req, res) => {
    try {
        const { orderId, easebuzzResponse } = req.body;

        if (!orderId || !easebuzzResponse?.txnid || !easebuzzResponse?.hash) {
            return res.status(400).json({
                success: false,
                message: "Missing required payment verification parameters"
            });
        }

        const order = await Order.findOne({
            _id: orderId,
            user: req.user._id
        });

        if (!order) {
            return res.status(404).json({
                success: false,
                message: "Order not found"
            });
        }

        const result = await settleEasebuzzResponse(easebuzzResponse);
        if (result.body.order && String(result.body.order._id) !== String(order._id)) {
            return res.status(400).json({
                success: false,
                message: "Payment does not belong to this order"
            });
        }

        return res.status(result.statusCode).json(result.body);
    } catch (error) {
        console.error("Verify payment error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error during payment verification"
        });
    }
};

const handleCallback = async (req, res) => {
    try {
        const result = await settleEasebuzzResponse(req.body || {});
        const params = new URLSearchParams({
            orderId: result.body.orderId || "",
            payment: result.body.success ? "success" : "failed"
        });
        return res.redirect(303, `${clientUrl()}/checkout?${params.toString()}`);
    } catch (error) {
        console.error("Easebuzz callback error:", error);
        return res.redirect(303, `${clientUrl()}/checkout?payment=failed`);
    }
};

module.exports = {
    createPayment,
    getPaymentById,
    verifyPayment,
    handleCallback,
    markPaymentPending,
    markPaymentPaid,
    markPaymentFailed,
    markPaymentRefunded
};
