const crypto = require("crypto");
const axios = require("axios");

const getEasebuzzConfig = () => {
    const environment = process.env.EASEBUZZ_ENVIRONMENT || "test";
    const isProduction = environment === "production";
    const baseUrl = process.env.EASEBUZZ_BASE_URL ||
        (isProduction ? "https://pay.easebuzz.in" : "https://testpay.easebuzz.in");

    return {
        key: process.env.EASEBUZZ_KEY,
        salt: process.env.EASEBUZZ_SALT,
        baseUrl,
        initiateUrl: `${baseUrl}/payment/initiateLink`,
        checkoutUrl: `${baseUrl}/pay/`,
        refundUrl: process.env.EASEBUZZ_REFUND_URL || "https://dashboard.easebuzz.in/transaction/v2/refund",
        environment
    };
};

const hasEasebuzzCredentials = () => {
    const config = getEasebuzzConfig();
    return Boolean(config.key && config.salt);
};

const sha512 = (value) => crypto.createHash("sha512").update(value).digest("hex");

const createInitiateHash = ({ key, txnid, amount, productinfo, firstname, email, salt }) =>
    sha512(`${key}|${txnid}|${amount}|${productinfo}|${firstname}|${email}|||||||||||${salt}`);

const createResponseHash = ({ key, salt, status, email, firstname, productinfo, amount, txnid, response }) => {
    const additional = [
        response.udf5,
        response.udf4,
        response.udf3,
        response.udf2,
        response.udf1,
        response.udf6,
        response.udf7,
        response.udf8,
        response.udf9,
        response.udf10
    ].map((value) => value || "");

    return sha512([
        salt,
        status,
        ...additional,
        email,
        firstname,
        productinfo,
        amount,
        txnid,
        key
    ].join("|"));
};

const safeEqual = (left, right) => {
    if (!left || !right || left.length !== right.length) return false;
    return crypto.timingSafeEqual(Buffer.from(left), Buffer.from(right));
};

const createEasebuzzOrder = async ({
    amountInPaise,
    receipt,
    customer = {}
}) => {
    if (!Number.isInteger(amountInPaise) || amountInPaise <= 0) {
        throw new Error("Invalid payment amount");
    }
    if (!receipt || typeof receipt !== "string") {
        throw new Error("Invalid payment receipt");
    }

    const config = getEasebuzzConfig();
    if (!hasEasebuzzCredentials()) {
        throw new Error("Easebuzz credentials are not configured");
    }

    const returnUrl = `${process.env.API_PUBLIC_URL || "http://localhost:5000"}/api/payments/easebuzz/callback`;

    const amount = (amountInPaise / 100).toFixed(2);
    const productinfo = "AFC Food Order";
    const firstname = String(customer.name || "Customer").trim().slice(0, 100);
    const email = String(customer.email || "customer@example.com").trim();
    const phone = String(customer.phone || "9999999999").replace(/\D/g, "").slice(-10) || "9999999999";

    const fields = {
        key: config.key,
        txnid: receipt,
        amount,
        productinfo,
        firstname,
        phone,
        email,
        surl: returnUrl,
        furl: returnUrl,
        udf1: receipt
    };
    fields.hash = createInitiateHash({ ...fields, salt: config.salt });

    try {
        const response = await axios.post(
            config.initiateUrl,
            new URLSearchParams(fields).toString(),
            { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
        );
        const data = response.data || {};
        if (String(data.status) !== "1" || !data.data) {
            throw new Error(data.error_desc || data.message || "Easebuzz rejected the payment request");
        }

        return {
            txnid: receipt,
            access_key: data.data,
            payment_url: `${config.checkoutUrl}${data.data}`,
            amount,
            currency: "INR",
            status: "created"
        };
    } catch (error) {
        console.error("Easebuzz order creation error:", error.response?.data || error.message);
        throw new Error(error.response?.data?.error_desc || error.message || "Failed to create Easebuzz payment");
    }
};

const verifyEasebuzzResponse = (response) => {
    const config = getEasebuzzConfig();
    if (!hasEasebuzzCredentials() || !response || !response.hash) return false;

    const expected = createResponseHash({
        key: config.key,
        salt: config.salt,
        status: response.status,
        email: response.email,
        firstname: response.firstname,
        productinfo: response.productinfo,
        amount: response.amount,
        txnid: response.txnid,
        response
    });
    return safeEqual(String(response.hash).toLowerCase(), expected.toLowerCase());
};

const createEasebuzzRefund = async ({ providerPaymentId, amountInPaise, receipt, phone, email }) => {
    if (!providerPaymentId || !Number.isInteger(amountInPaise) || amountInPaise <= 0) {
        throw new Error("Invalid payment details for Easebuzz refund");
    }

    const config = getEasebuzzConfig();
    if (!hasEasebuzzCredentials()) throw new Error("Easebuzz credentials are not configured");

    const amount = (amountInPaise / 100).toFixed(2);
    const hash = sha512(`${config.key}|${providerPaymentId}|${amount}|${config.salt}`);
    const response = await axios.post(
        config.refundUrl,
        new URLSearchParams({
            key: config.key,
            txnid: providerPaymentId,
            amount,
            phone: String(phone || "9999999999").replace(/\D/g, "").slice(-10),
            email: email || "customer@example.com",
            refund_amount: amount,
            hash,
            udf1: receipt || ""
        }).toString(),
        { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );

    if (String(response.data?.status) !== "1") {
        throw new Error(response.data?.error_desc || response.data?.message || "Easebuzz refund failed");
    }
    return response.data;
};

module.exports = {
    createEasebuzzOrder,
    createEasebuzzRefund,
    verifyEasebuzzResponse,
    hasEasebuzzCredentials
};
